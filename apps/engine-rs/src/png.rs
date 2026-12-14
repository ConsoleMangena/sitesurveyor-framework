//! A minimal PNG encoder for RGBA tiles: IHDR, one IDAT of zlib *stored*
//! blocks, IEND. Stored blocks are uncompressed, which is larger than a
//! filtered/deflated PNG but valid everywhere and dependency-free — a 256px
//! tile is encoded a few hundred times per pan, and correctness beats ratio.

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &byte in bytes {
        crc ^= byte as u32;
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

fn adler32(bytes: &[u8]) -> u32 {
    const MOD: u32 = 65_521;
    let (mut a, mut b) = (1u32, 0u32);
    for &byte in bytes {
        a = (a + byte as u32) % MOD;
        b = (b + a) % MOD;
    }
    (b << 16) | a
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let crc = crc32(&out[start..]);
    out.extend_from_slice(&crc.to_be_bytes());
}

/// Encode an RGBA8 image. `rgba` is row-major, 4 bytes per pixel.
pub fn encode_rgba(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    assert_eq!(rgba.len(), (width * height * 4) as usize);
    let mut out = Vec::with_capacity(rgba.len() / 2 + 1024);
    out.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit, colour type 6 (RGBA)
    chunk(&mut out, b"IHDR", &ihdr);

    // Raw scanlines: filter byte 0 per row.
    let stride = width as usize * 4;
    let mut raw = Vec::with_capacity((stride + 1) * height as usize);
    for row in 0..height as usize {
        raw.push(0);
        raw.extend_from_slice(&rgba[row * stride..(row + 1) * stride]);
    }

    // zlib: header 0x78 0x01 (no/low compression window check passes with
    // stored blocks), stored blocks of at most 65535 bytes, Adler-32 tail.
    let mut idat = Vec::with_capacity(raw.len() + 64);
    idat.extend_from_slice(&[0x78, 0x01]);
    let mut offset = 0;
    loop {
        let take = (raw.len() - offset).min(65_535);
        let last = offset + take >= raw.len();
        idat.push(if last { 1 } else { 0 });
        idat.extend_from_slice(&(take as u16).to_le_bytes());
        idat.extend_from_slice(&(!(take as u16)).to_le_bytes());
        idat.extend_from_slice(&raw[offset..offset + take]);
        offset += take;
        if last {
            break;
        }
    }
    idat.extend_from_slice(&adler32(&raw).to_be_bytes());
    chunk(&mut out, b"IDAT", &idat);
    chunk(&mut out, b"IEND", &[]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_encoder_emits_a_png_signature_and_chunks() {
        let png = encode_rgba(2, 1, &[255, 0, 0, 255, 0, 255, 0, 128]);
        assert_eq!(&png[0..8], &[137, 80, 78, 71, 13, 10, 26, 10]);
        assert!(png.windows(4).any(|w| w == b"IHDR"));
        assert!(png.windows(4).any(|w| w == b"IDAT"));
        assert!(png.windows(4).any(|w| w == b"IEND"));
        // CRC32 of "IEND" with no data is the well-known constant.
        assert_eq!(crc32(b"IEND"), 0xAE42_6082);
    }
}
