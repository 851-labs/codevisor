use socket2::SockRef;
use std::io;
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::os::windows::io::BorrowedSocket;
pub use tokio::net::{
    TcpStream as Stream,
    tcp::{OwnedReadHalf, OwnedWriteHalf},
};

pub fn pair(raw: u64) -> io::Result<(TcpStream, TcpStream)> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    // Blood retains the original socket throughout codevisor_net_accept.
    let borrowed = unsafe { BorrowedSocket::borrow_raw(raw) };
    let client = SockRef::from(&borrowed).try_clone()?;
    client.connect(&listener.local_addr()?.into())?;
    let client = TcpStream::from(client);
    let (server, peer) = listener.accept()?;
    if peer != client.local_addr()? {
        return Err(io::Error::other("unexpected loopback peer"));
    }
    server.set_nodelay(true)?;
    client.set_nodelay(true)?;
    Ok((server, client))
}

pub fn detach(duplicate: TcpStream) -> i64 {
    drop(duplicate);
    0
}

#[test]
fn original_socket_exchanges_bytes_after_the_duplicate_is_closed() -> io::Result<()> {
    use socket2::{Domain, Socket, Type};
    use std::io::{Read, Write};
    use std::os::windows::io::AsRawSocket;

    let mut original = TcpStream::from(Socket::new(Domain::IPV4, Type::STREAM, None)?);
    let (mut server, duplicate) = pair(original.as_raw_socket())?;
    detach(duplicate);

    original.write_all(b"request")?;
    let mut bytes = [0; 7];
    server.read_exact(&mut bytes)?;
    assert_eq!(&bytes, b"request");
    server.write_all(b"respond")?;
    original.read_exact(&mut bytes)?;
    assert_eq!(&bytes, b"respond");
    Ok(())
}
