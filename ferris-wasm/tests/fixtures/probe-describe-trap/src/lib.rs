//! Probe guest for the "never publish an undescribed instance" branch of trap
//! recovery.
//!
//! The component loads and serves `/ping`, but `describe()` executes the wasm
//! `unreachable` instruction. A store that loads it without describing it
//! (`swap_load_with_name`) traps on `/trap`; the recovery compiles a candidate,
//! whose `describe()` traps too, so the store must keep the poisoned instance
//! instead of publishing a primordial-only replacement.

wit_bindgen::generate!({
    world: "ferris-app",
    path: "../../../wit/ferris.wit",
});

fn text(body: String) -> Response {
    Response {
        status: 200,
        headers: vec![],
        body: body.into_bytes(),
    }
}

struct ProbeDescribeTrap;

impl Guest for ProbeDescribeTrap {
    async fn describe() -> Result<ferris::framework::descriptor::Descriptor, Error> {
        // A real wasm trap: the host observes `wasmtime::Error::Trap`, exactly
        // like a runaway guest, never a typed rejection.
        core::arch::wasm32::unreachable()
    }

    async fn handle_request(_route_id: String, req: Request) -> Result<Response, Error> {
        match req.path.as_str() {
            "/ping" => Ok(text("pong".to_string())),
            "/trap" => core::arch::wasm32::unreachable(),
            _ => Err(Error::NotFound(format!("unknown route: {}", req.path))),
        }
    }

    async fn doctype_event(
        _event: String,
        _doctype: String,
        _name: String,
        _data: String,
    ) -> Result<(), Error> {
        Ok(())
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

export!(ProbeDescribeTrap);
