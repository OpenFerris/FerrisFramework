//! Probe guest for the durable doctype-event outbox (P0.5).
//!
//! It declares no route and no capability: the only surface under test is
//! `doctype_event`, which switches on the event name to exercise the delivery
//! outcomes the host must handle without losing the event.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

wit_bindgen::generate!({
    world: "ferris-app",
    path: "../../../wit/ferris.wit",
});

// `response`/`text` (a 200 with a streamed body) and the stream mechanics.
include!("../../guest_support.rs");

struct ProbeEvents;

impl Guest for ProbeEvents {
    async fn describe() -> Result<ferris::framework::descriptor::Descriptor, Error> {
        Ok(ferris::framework::descriptor::Descriptor {
            capabilities: Vec::new(),
            declarations: Vec::new(),
            version: None,
        })
    }

    async fn handle_request(_route_id: String, _req: Request) -> Result<Response, Error> {
        Err(Error::NotFound("probe-events declares no route".to_string()))
    }

    async fn doctype_event(
        event: String,
        _doctype: String,
        _name: String,
        _data: String,
    ) -> Result<(), Error> {
        match event.as_str() {
            // A real wasm trap: the instance is poisoned and the host must
            // rebuild it before the next attempt.
            "trap" => core::arch::wasm32::unreachable(),
            // A typed business rejection, retried until it ends in `dead`.
            "fail" => Err(Error::Internal(
                "probe-events: deliberate business failure".to_string(),
            )),
            // Fails once and then succeeds: the reprocess test proves a dead
            // letter is not a tombstone.
            "fail-once" => {
                static FAILED: AtomicBool = AtomicBool::new(false);
                if FAILED.swap(true, Ordering::SeqCst) {
                    Ok(())
                } else {
                    Err(Error::Internal(
                        "probe-events: first attempt fails on purpose".to_string(),
                    ))
                }
            }
            // A slow guest: enough wall time for a burst to queue behind it.
            "slow" => {
                std::thread::sleep(Duration::from_millis(1));
                Ok(())
            }
            _ => Ok(()),
        }
    }

    async fn ui_asset(_path: String) -> Result<Vec<u8>, Error> {
        Err(Error::NotFound("no assets".to_string()))
    }

    async fn ui_widget(_widget: String, _params: Vec<(String, String)>) -> Result<String, Error> {
        Err(Error::NotFound("no widget".to_string()))
    }

    async fn handle_stream(_stream_id: String, _chunk: Vec<u8>) -> Result<Vec<u8>, Error> {
        Ok(Vec::new())
    }

    async fn handle_stream_event(_stream_id: String, _event: StreamEvent) -> Result<(), Error> {
        Ok(())
    }

    async fn handle_datagram(
        _stream_id: String,
        _data: Vec<u8>,
        _peer: String,
    ) -> Result<Vec<u8>, Error> {
        Ok(Vec::new())
    }

    async fn handle_job(_job_type: String, _payload: String) -> Result<String, Error> {
        Ok(String::new())
    }
}

export!(ProbeEvents);
