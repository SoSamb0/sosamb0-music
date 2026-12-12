//! Opus for Symphonia: its Ogg and Matroska readers already hand out Opus packets, this turns them
//! into audio with opus-rs (a pure-Rust port of libopus).

use opus_rs::multistream::{ChannelMappingTable, MultistreamDecoder};
use opus_rs::OpusDecoder as Single;
use symphonia::core::audio::{AsGenericAudioBufferRef, AudioBuffer, AudioMut, AudioSpec, Channels, GenericAudioBufferRef, Position};
use symphonia::core::codecs::audio::well_known::CODEC_ID_OPUS;
use symphonia::core::codecs::audio::{AudioCodecParameters, AudioDecoder, AudioDecoderOptions, FinalizeResult};
use symphonia::core::codecs::registry::{RegisterableAudioDecoder, SupportedAudioCodec};
use symphonia::core::codecs::CodecInfo;
use symphonia::core::errors::{Error, Result};
use symphonia::core::packet::PacketRef;

/// Opus always decodes at 48 kHz.
const RATE: u32 = 48_000;
/// The longest Opus packet: 120 ms.
const MAX_FRAMES: usize = 5760;

const SUPPORTED: &[SupportedAudioCodec] = &[SupportedAudioCodec {
    id: CODEC_ID_OPUS,
    info: CodecInfo { short_name: "opus", long_name: "Opus", profiles: &[] },
}];

enum Inner {
    /// Mono or stereo (channel mapping family 0).
    Single(Box<Single>),
    /// Surround (family 1 and up): several streams mapped onto the output channels.
    Multi(MultistreamDecoder),
}

pub struct OpusDecoder {
    params: AudioCodecParameters,
    opts: AudioDecoderOptions,
    inner: Inner,
    channels: usize,
    /// The file's output gain (OpusHead), as a factor.
    gain: f32,
    /// Frames still to drop from the start: the encoder's start-up delay (OpusHead pre-skip).
    /// Neither Symphonia container reader trims it.
    pre_skip: usize,
    interleaved: Vec<f32>,
    buf: AudioBuffer<f32>,
}

/// The parts of the OpusHead header (RFC 7845 §5.1) a decoder needs.
struct Head {
    channels: u8,
    pre_skip: u16,
    gain_q8: i16,
    family: u8,
    table: Vec<u8>,
}

fn read_head(data: &[u8]) -> Option<Head> {
    if data.len() < 19 || &data[..8] != b"OpusHead" || data[8] >> 4 != 0 {
        return None;
    }
    Some(Head {
        channels: data[9],
        pre_skip: u16::from_le_bytes([data[10], data[11]]),
        gain_q8: i16::from_le_bytes([data[16], data[17]]),
        family: data[18],
        table: data[19..].to_vec(),
    })
}

/// Vorbis channel order, which Opus uses (RFC 7845 §5.1.1.2).
fn layout(channels: u8) -> Channels {
    use Position as P;
    let p = match channels {
        1 => P::FRONT_CENTER,
        2 => P::FRONT_LEFT | P::FRONT_RIGHT,
        3 => P::FRONT_LEFT | P::FRONT_CENTER | P::FRONT_RIGHT,
        4 => P::FRONT_LEFT | P::FRONT_RIGHT | P::REAR_LEFT | P::REAR_RIGHT,
        5 => P::FRONT_LEFT | P::FRONT_CENTER | P::FRONT_RIGHT | P::REAR_LEFT | P::REAR_RIGHT,
        6 => P::FRONT_LEFT | P::FRONT_CENTER | P::FRONT_RIGHT | P::REAR_LEFT | P::REAR_RIGHT | P::LFE1,
        n => return Channels::Discrete(u16::from(n)),
    };
    Channels::Positioned(p)
}

impl OpusDecoder {
    fn try_new(params: &AudioCodecParameters, opts: &AudioDecoderOptions) -> Result<Self> {
        let head = params
            .extra_data
            .as_deref()
            .and_then(read_head)
            .ok_or(Error::Unsupported("opus: missing or unknown OpusHead"))?;
        let channels = head.channels.max(1);
        let inner = if head.family == 0 {
            if channels > 2 {
                return Err(Error::Unsupported("opus: more than two channels without a mapping table"));
            }
            Inner::Single(Box::new(Single::new(RATE as i32, channels as usize).map_err(Error::Unsupported)?))
        } else {
            let table = ChannelMappingTable::parse(head.family, channels, &head.table)
                .ok_or(Error::Unsupported("opus: bad channel mapping table"))?;
            Inner::Multi(MultistreamDecoder::new(RATE as i32, table).map_err(Error::Unsupported)?)
        };
        let spec = AudioSpec::new(RATE, layout(channels));
        Ok(OpusDecoder {
            params: params.clone(),
            opts: *opts,
            inner,
            channels: channels as usize,
            pre_skip: usize::from(head.pre_skip),
            gain: 10f32.powf(f32::from(head.gain_q8) / (20.0 * 256.0)),
            interleaved: vec![0.0; MAX_FRAMES * channels as usize],
            buf: AudioBuffer::new(spec, MAX_FRAMES),
        })
    }

    fn decode_inner(&mut self, packet: &PacketRef<'_>) -> Result<()> {
        let frames = match &mut self.inner {
            Inner::Single(d) => d.decode(packet.data, MAX_FRAMES, &mut self.interleaved),
            Inner::Multi(d) => d.decode(packet.data, MAX_FRAMES, &mut self.interleaved),
        }
        .map_err(Error::DecodeError)?;

        self.buf.clear();
        self.buf.render_uninit(Some(frames));
        let ch = self.channels;
        for c in 0..ch {
            let plane = self.buf.plane_mut(c).ok_or(Error::DecodeError("opus: missing audio plane"))?;
            for (i, s) in plane.iter_mut().take(frames).enumerate() {
                *s = self.interleaved[i * ch + c] * self.gain;
            }
        }
        let lead = self.pre_skip.min(frames);
        self.pre_skip -= lead;
        if self.opts.gapless {
            let start = (packet.trim_start.get() as usize).max(lead).min(frames);
            self.buf.trim(start, packet.trim_end.get() as usize);
        } else {
            self.buf.trim(lead, 0);
        }
        Ok(())
    }
}

impl AudioDecoder for OpusDecoder {
    fn reset(&mut self) {
        // A fresh decoder: Opus keeps prediction state between packets, which a seek breaks.
        // After a seek the start-up delay is behind us (the container's timestamps include it).
        if let Ok(d) = OpusDecoder::try_new(&self.params, &self.opts) {
            self.inner = d.inner;
        }
        self.pre_skip = 0;
    }

    fn codec_info(&self) -> &CodecInfo {
        &SUPPORTED[0].info
    }

    fn codec_params(&self) -> &AudioCodecParameters {
        &self.params
    }

    fn decode_ref(&mut self, packet: &PacketRef<'_>) -> Result<GenericAudioBufferRef<'_>> {
        if let Err(e) = self.decode_inner(packet) {
            self.buf.clear();
            return Err(e);
        }
        Ok(self.buf.as_generic_audio_buffer_ref())
    }

    fn finalize(&mut self) -> FinalizeResult {
        Default::default()
    }

    fn last_decoded(&self) -> GenericAudioBufferRef<'_> {
        self.buf.as_generic_audio_buffer_ref()
    }
}

impl RegisterableAudioDecoder for OpusDecoder {
    fn try_registry_new(params: &AudioCodecParameters, opts: &AudioDecoderOptions) -> Result<Box<dyn AudioDecoder>> {
        Ok(Box::new(OpusDecoder::try_new(params, opts)?))
    }

    fn supported_codecs() -> &'static [SupportedAudioCodec] {
        SUPPORTED
    }
}
