use super::{Client, Kind, Loaded, Request, Source};
use image::{ExtendedColorType, ImageEncoder, codecs::png::PngEncoder};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};

pub(super) fn poster() -> Vec<u8> {
    let mut png = Vec::new();
    PngEncoder::new(&mut png)
        .write_image(&[10, 20, 30], 1, 1, ExtendedColorType::Rgb8)
        .unwrap();
    png
}

#[tokio::test]
async fn a_missing_original_only_falls_back_to_a_poster_in_the_editor() {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = Client::new(&format!("http://{}", server.local_addr().unwrap()), None).unwrap();
    let file = Request {
        name: "flower.png".into(),
        url: "/v1/files/flower".into(),
        kind: Kind::Image,
        size: None,
        text: None,
    };
    let preview = poster();
    for source in [Source::Original(client.clone()), Source::Server(client)] {
        let editor = matches!(source, Source::Server(_));
        let mut attempts = 0;
        let mut request = tokio::spawn(file.clone().load(source));
        let result = loop {
            let socket = tokio::select! {
                result = &mut request => break result.unwrap(),
                accepted = server.accept() => accepted.unwrap().0,
            };
            let mut reader = BufReader::new(socket);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert_ne!(reader.read_line(&mut headers).await.unwrap(), 0);
            }
            let (status, data) = match attempts {
                0 => {
                    assert!(headers.starts_with("GET /v1/files/flower "));
                    ("404 Not Found", &[][..])
                }
                1 if editor => {
                    assert!(headers.starts_with("GET /v1/files/flower?preview=1 "));
                    ("200 OK", preview.as_slice())
                }
                _ => panic!("Unexpected fallback request"),
            };
            attempts += 1;
            let response = format!(
                "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: image/png\r\nContent-Length: {}\r\n\r\n",
                data.len()
            );
            let stream = reader.get_mut();
            stream.write_all(response.as_bytes()).await.unwrap();
            stream.write_all(data).await.unwrap();
        };
        if editor {
            assert_eq!(attempts, 2);
            assert!(matches!(result, Ok(Loaded::Picture(_))));
        } else {
            assert_eq!(attempts, 1);
            assert!(result.is_err_and(|error| error.to_string().contains("404")));
        }
    }
}
