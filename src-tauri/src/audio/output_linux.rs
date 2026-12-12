//! Linux output through ALSA. Placeholder until the backend lands: every open fails, so the
//! engine reports "no device" instead of playing.

use std::sync::Arc;

use crossbeam_channel::Sender;
use rtrb::Consumer;

use super::backend::{OutCmd, OutShared};

pub fn spawn(consumer: Consumer<f64>, shared: Arc<OutShared>) -> Sender<OutCmd> {
    let (tx, rx) = crossbeam_channel::unbounded::<OutCmd>();
    std::thread::Builder::new()
        .name("lumen-output".into())
        .spawn(move || {
            let _keep = (consumer, shared);
            for cmd in rx {
                match cmd {
                    OutCmd::Open { reply, .. } => {
                        let _ = reply.send(Err("ALSA output is not ready yet".into()));
                    }
                    OutCmd::Pause(reply) => {
                        let _ = reply.send(());
                    }
                    OutCmd::Flush { reply, .. } => {
                        let _ = reply.send(());
                    }
                    OutCmd::ListDevices(reply) => {
                        let _ = reply.send(Vec::new());
                    }
                    OutCmd::Start | OutCmd::Close => {}
                }
            }
        })
        .expect("spawn output thread");
    tx
}
