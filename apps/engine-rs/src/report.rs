//! A minimal PDF writer: the field report a survey hands over.
//!
//! The dossier is JSON and Markdown — good for a machine, wrong for a client.
//! What an operator takes to a site meeting is a printable few pages: the AOI,
//! the layers the run read, the score's summary, the limitations, and the map.
//! So this writes a real PDF with no dependency at all: the base-14 Helvetica
//! the format ships with, and images embedded as zlib-free (stored) RGB.
//!
//! The output is A4 portrait, one column, and it opens in any reader — which is
//! the whole point of not inventing a format of our own.
//!
//! The file is written the way the specification describes it rather than by
//! guesswork: a header, then one object per font, page, content stream, picture
//! and the document information, then an `xref` table whose every entry is the
//! byte offset that object was actually written at, then a trailer carrying
//! `/Root` and `/Size`, then `%%EOF`. Nothing is compressed and no byte is
//! filtered: a picture is stored as the RGB triples it arrived as. An offset
//! that points a byte off is the one error a reader cannot recover from, so
//! every part that must be exact is kept simple enough to check by eye, and the
//! tests below parse the output back and check it.
//!
//! Text is measured with `/Helvetica`'s advance widths, not with a guess at the
//! character count, so a wrap point is where the glyphs end. The column is
//! 483 pt between 56 pt margins; a heading that would land alone at the foot of
//! a page moves to the next one, and a picture larger than what is left of the
//! page takes a fresh page rather than a caption stranded on its own.

/// The report being built, page by page.
pub struct Report {
    title: String,
    ops: Vec<Op>,
}

/// One thing the report says, in the order the dossier put it.
enum Op {
    Heading(String),
    Line(String),
    Image {
        rgb: Vec<u8>,
        width: u32,
        height: u32,
        caption: String,
    },
    Rule,
}

// A4 portrait in points: 210 mm by 297 mm, which is what a printer tray here
// loads.
const PAGE_WIDTH: f64 = 595.276;
const PAGE_HEIGHT: f64 = 841.89;
const MARGIN: f64 = 56.0;
const COLUMN_WIDTH: f64 = PAGE_WIDTH - 2.0 * MARGIN;
/// From the top margin down to the bottom one: everything a page may hold.
const CONTENT_HEIGHT: f64 = PAGE_HEIGHT - 2.0 * MARGIN;

// The title is the one size the brief does not name; 20 pt bold under a rule
// reads as a title above 14 pt section headings without either shouting.
const TITLE_SIZE: f64 = 20.0;
const TITLE_LEADING: f64 = 24.0;
const TITLE_RULE_GAP: f64 = 10.0;

const HEADING_SIZE: f64 = 14.0;
const HEADING_LEADING: f64 = 17.5;
/// Air above a heading is what makes it a heading; it is skipped only when the
/// heading is the first thing on a page, where the margin already supplies it.
const HEADING_SPACE_ABOVE: f64 = 16.0;
const HEADING_SPACE_BELOW: f64 = 4.0;

const BODY_SIZE: f64 = 10.5;
const BODY_LEADING: f64 = 15.0;

// A caption is set smaller than the body so it reads as subordinate to the
// picture, and leading is tighter because it is set below an image, not inside
// running prose.
const CAPTION_SIZE: f64 = 9.0;
const CAPTION_LEADING: f64 = 12.0;
const PICTURE_GAP: f64 = 8.0;

const RULE_GAP_ABOVE: f64 = 10.0;
const RULE_GAP_BELOW: f64 = 12.0;

// Helvetica's ascender is 0.718 em. A line box gives it 0.8, so the capitals of
// a line sit a hair below the box top and the leading supplies the rest below.
const ASCENT: f64 = 0.8;

/// A picture is never squeezed below this: a caption long enough to eat the
/// page would otherwise leave a sliver where a map should be.
const MIN_PICTURE_HEIGHT: f64 = 24.0;

/// `/Helvetica`'s advance widths in 1/1000 em, from space (32) to tilde (126).
///
/// The format's own note calls 0.5 em per character a fair average, and it is —
/// until a line is all capitals, where `W` is 0.944 em and `M` 0.833, and an
/// average-sized estimate lets the text run off the paper. These are the widths
/// the font actually carries, sixteen code points per row.
const HELVETICA_WIDTHS: [u16; 95] = [
    // 32..=47: space ! " # $ % & ' ( ) * + , - . /
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
    // 48..=63: 0-9 : ; < = > ?
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
    // 64..=79: @ A B C D E F G H I J K L M N O
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    // 80..=95: P Q R S T U V W X Y Z [ \ ] ^ _
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
    // 96..=111: ` a b c d e f g h i j k l m n o
    333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
    // 112..=126: p q r s t u v w x y z { | } ~
    556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/// `/Helvetica-Bold`'s advance widths, same order.
///
/// A second table rather than a scale factor on the first: bold is not a
/// uniform widening — `n` is 611 against 556, `i` is 278 against 222, and some
/// capitals are the same in both — and headings are wrapped with this table, so
/// an approximate bold width would either crowd the margin or wrap early.
const HELVETICA_BOLD_WIDTHS: [u16; 95] = [
    // 32..=47
    278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
    // 48..=63
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
    // 64..=79
    975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
    // 80..=95
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
    // 96..=111
    333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
    // 112..=126
    611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

impl Report {
    pub fn new(title: &str) -> Self {
        Report {
            title: title.to_string(),
            ops: Vec::new(),
        }
    }

    /// A section heading.
    pub fn heading(&mut self, text: &str) {
        self.ops.push(Op::Heading(text.to_string()));
    }

    /// One line of body text; long lines are wrapped to the page.
    pub fn line(&mut self, text: &str) {
        self.ops.push(Op::Line(text.to_string()));
    }

    /// A horizontal rule, to close a section.
    pub fn rule(&mut self) {
        self.ops.push(Op::Rule);
    }

    /// A packed RGB24 image, fitted to the text column, with a caption under it.
    ///
    /// The buffer has to be exactly `width × height × 3` bytes: an image whose
    /// data disagrees with the size written in its dictionary is a file some
    /// readers paint as noise and others refuse, so the mismatch is reported
    /// here, where a caller can still say which layer it came from, rather than
    /// handed on to the client. A zero-sized image is refused for the same
    /// reason — it would satisfy the arithmetic and then divide the fit by zero.
    pub fn image(
        &mut self,
        rgb: &[u8],
        width: u32,
        height: u32,
        caption: &str,
    ) -> Result<(), String> {
        let expected = expected_rgb_len(width, height)
            .ok_or_else(|| format!("image {width}x{height} has no pixels to draw"))?;
        if rgb.len() != expected {
            return Err(format!(
                "image {width}x{height} needs {expected} bytes of RGB, but the buffer is {}",
                rgb.len()
            ));
        }
        self.ops.push(Op::Image {
            rgb: rgb.to_vec(),
            width,
            height,
            caption: caption.to_string(),
        });
        Ok(())
    }

    /// The finished document.
    ///
    /// Always a whole file: a report with no ops comes out as one page carrying
    /// the title and the rule under it, which is still a document a reader opens
    /// rather than an error the caller has to explain.
    pub fn into_pdf(self) -> Vec<u8> {
        let mut layout = Layout::new();
        layout.title(&self.title);
        for op in self.ops {
            match op {
                Op::Heading(text) => layout.heading(&text),
                Op::Line(text) => layout.body(&text),
                Op::Image {
                    rgb,
                    width,
                    height,
                    caption,
                } => layout.picture(rgb, width, height, &caption),
                Op::Rule => layout.rule(),
            }
        }
        serialise(&self.title, &layout.pages, &layout.pictures)
    }
}

/// How many bytes an RGB buffer of this size must hold, or `None` when the size
/// is not one a page can carry.
fn expected_rgb_len(width: u32, height: u32) -> Option<usize> {
    if width == 0 || height == 0 {
        return None;
    }
    (width as usize)
        .checked_mul(height as usize)?
        .checked_mul(3)
}

/// One glyph's advance in 1/1000 em.
fn advance_width(ch: char, bold: bool) -> u16 {
    let code = ch as u32;
    if (32..=126).contains(&code) {
        let table = if bold {
            &HELVETICA_BOLD_WIDTHS
        } else {
            &HELVETICA_WIDTHS
        };
        table[(code - 32) as usize]
    } else if ch == '\u{2014}' || ch == '\u{2026}' {
        // The em dash and the ellipsis are a full em wide in both fonts; at the
        // letter width below, a line carrying a handful of dashes would run
        // past the margin it was measured against.
        1000
    } else {
        // Tabs, the Latin-1 letters kept as single bytes, the WinAnsi
        // punctuation, and the '?' stood in for everything else: 556 is what an
        // accented lowercase letter is in both fonts, which is most of these.
        556
    }
}

/// Advance width of `text` in points at `size`, summed from the metric tables.
fn advance(text: &str, size: f64, bold: bool) -> f64 {
    let thousandths: u32 = text
        .chars()
        .map(|ch| u32::from(advance_width(ch, bold)))
        .sum();
    thousandths as f64 * size / 1000.0
}

/// Break `text` into lines that each measure at most `column` wide.
///
/// Words are kept whole where they fit. A word wider than the column on its own
/// — a URL, a file name, a long layer id — is cut at the character that crosses
/// the margin, because no rule about breaking on whitespace is worth text off
/// the paper.
fn wrap(text: &str, size: f64, bold: bool, column: f64) -> Vec<String> {
    let space = advance(" ", size, bold);
    let mut lines: Vec<String> = Vec::new();
    let mut line = String::new();
    let mut width = 0.0;
    for word in text.split_whitespace() {
        let word_width = advance(word, size, bold);
        if !line.is_empty() {
            if width + space + word_width <= column {
                line.push(' ');
                line.push_str(word);
                width += space + word_width;
                continue;
            }
            lines.push(std::mem::take(&mut line));
            width = 0.0;
        }
        if word_width <= column {
            line.push_str(word);
            width = word_width;
            continue;
        }
        for ch in word.chars() {
            let step = f64::from(advance_width(ch, bold)) * size / 1000.0;
            if !line.is_empty() && width + step > column {
                lines.push(std::mem::take(&mut line));
                width = 0.0;
            }
            line.push(ch);
            width += step;
        }
    }
    if !line.is_empty() {
        lines.push(line);
    }
    lines
}

/// Write `text` as a PDF literal string, escapes applied.
///
/// `\`, `(` and `)` are what a literal string reserves, so they are escaped;
/// other control characters are dropped, except tab and newline, which the
/// format allows inside a string. Carriage returns go, always: they come from
/// text files and draw nothing.
///
/// Bytes from 0xA0 to 0xFF are written as their single WinAnsi byte, and the
/// font dictionaries declare `/WinAnsiEncoding` for exactly that reason, so a
/// degree sign, a micro sign or a squared suffix in a table of numbers survives.
/// A character the base-14 fonts have no glyph for becomes `?`: a visible
/// placeholder is better than a silent gap where a number should be.
fn push_literal(out: &mut Vec<u8>, text: &str) {
    out.push(b'(');
    for ch in text.chars() {
        match ch {
            '\\' => out.extend_from_slice(b"\\\\"),
            '(' => out.extend_from_slice(b"\\("),
            ')' => out.extend_from_slice(b"\\)"),
            '\t' | '\n' => out.push(ch as u8),
            '\r' => {}
            ch if ch.is_control() => {}
            '\u{a0}' => out.push(b' '),
            ch if (ch as u32) <= 0xFF => out.push(ch as u8),
            ch => out.push(winansi_special(ch).unwrap_or(b'?')),
        }
    }
    out.push(b')');
}

/// The typographic characters WinAnsi carries above 0xFF, at the bytes
/// 0x80–0x9F that WinAnsiEncoding defines for them.
///
/// An em dash is in almost every line the engine writes — the target line reads
/// `Centre -19.50123, 17.20123 — 10 m cell, 0.86 km², EPSG:32734` — so this is
/// the one character where a `?` would be noticed and blamed on the report
/// rather than on the font.
fn winansi_special(ch: char) -> Option<u8> {
    Some(match ch {
        '\u{20ac}' => 0x80, // euro sign
        '\u{2026}' => 0x85, // ellipsis
        '\u{2018}' => 0x91, // left single quotation mark
        '\u{2019}' => 0x92, // right single quotation mark, and the apostrophe
        '\u{201c}' => 0x93, // left double quotation mark
        '\u{201d}' => 0x94, // right double quotation mark
        '\u{2022}' => 0x95, // bullet
        '\u{2013}' => 0x96, // en dash
        '\u{2014}' => 0x97, // em dash
        '\u{2122}' => 0x99, // trade mark sign
        _ => return None,
    })
}

/// Write `text` as a PDF *text string*: UTF-16BE behind a byte-order mark, in
/// hex so nothing has to be escaped.
///
/// This is not the same thing as the literal strings in a content stream. Those
/// are decoded with the font's encoding, which is why the writer above can hand
/// out WinAnsi bytes. The document information dictionary is read as
/// PDFDocEncoding — a table in which 0x97 is `Š`, not the em dash WinAnsi puts
/// there, so the title in a reader's window came out as `SiteSurveyor field
/// report Š …`. A BOM and UTF-16BE is the one form a reader decodes without
/// consulting a table at all.
fn push_text_string(out: &mut Vec<u8>, text: &str) {
    out.push(b'<');
    out.extend_from_slice(b"FEFF");
    for unit in text.encode_utf16() {
        out.extend_from_slice(format!("{unit:04X}").as_bytes());
    }
    out.push(b'>');
}

/// A PDF number: three decimals at most, trailing zeros trimmed, so a
/// coordinate and a font size read as the same kind of thing in the file.
fn num(value: f64) -> String {
    let mut text = format!("{value:.3}");
    while text.ends_with('0') {
        text.pop();
    }
    if text.ends_with('.') {
        text.pop();
    }
    text
}

/// One page being filled: its content stream, and the pictures that stream
/// draws, as indices into the layout's picture list.
#[derive(Default)]
struct Page {
    content: Vec<u8>,
    images: Vec<usize>,
}

/// A picture waiting to become an XObject.
struct Picture {
    rgb: Vec<u8>,
    width: u32,
    height: u32,
}

/// Where the cursor is and what has been written so far.
struct Layout {
    pages: Vec<Page>,
    pictures: Vec<Picture>,
    /// The top of the next line box on the current page, in points from the
    /// bottom of the page: the coordinate system a reader uses.
    y: f64,
}

impl Layout {
    fn new() -> Self {
        let mut layout = Layout {
            pages: Vec::new(),
            pictures: Vec::new(),
            y: 0.0,
        };
        layout.new_page();
        layout
    }

    fn new_page(&mut self) {
        self.pages.push(Page::default());
        self.y = PAGE_HEIGHT - MARGIN;
    }

    fn page(&mut self) -> &mut Page {
        self.pages
            .last_mut()
            .expect("a layout always has a page open")
    }

    fn page_is_empty(&self) -> bool {
        match self.pages.last() {
            Some(page) => page.content.is_empty(),
            None => true,
        }
    }

    /// Break to a new page unless `height` still fits above the bottom margin.
    ///
    /// A page that has drawn nothing is never broken again: a caller clamps an
    /// item that is taller than the whole column, and breaking anyway would
    /// leave a blank page in front of every oversized picture.
    fn need(&mut self, height: f64) {
        if self.y - height < MARGIN && !self.page_is_empty() {
            self.new_page();
        }
    }

    /// Place one already-wrapped line, using the cursor as the top of its box.
    fn put(&mut self, text: &str, size: f64, bold: bool) {
        let font = if bold { "F2" } else { "F1" };
        let baseline = self.y - size * ASCENT;
        let mut run = format!(
            "BT /{font} {} Tf {} {} Td ",
            num(size),
            num(MARGIN),
            num(baseline)
        )
        .into_bytes();
        push_literal(&mut run, text);
        run.extend_from_slice(b" Tj ET\n");
        self.page().content.extend_from_slice(&run);
    }

    /// A hairline across the whole column at the cursor, in a grey that prints.
    fn hairline(&mut self, weight: f64, shade: f64) {
        let y = self.y;
        let stream = format!(
            "{} w {} G {} {} m {} {} l S\n",
            num(weight),
            num(shade),
            num(MARGIN),
            num(y),
            num(MARGIN + COLUMN_WIDTH),
            num(y)
        );
        self.page().content.extend_from_slice(stream.as_bytes());
    }

    /// The report's title and the rule under it: the first thing on page one.
    fn title(&mut self, text: &str) {
        for line in wrap(text, TITLE_SIZE, true, COLUMN_WIDTH) {
            // A title is a handful of words, but it is wrapped like anything
            // else: a programmatic one that runs long breaks rather than
            // printing its last lines on top of the bottom margin.
            self.need(TITLE_LEADING);
            self.put(&line, TITLE_SIZE, true);
            self.y -= TITLE_LEADING;
        }
        self.need(TITLE_RULE_GAP + RULE_GAP_BELOW);
        self.y -= TITLE_RULE_GAP;
        self.hairline(0.8, 0.2);
        self.y -= RULE_GAP_BELOW;
    }

    /// A section heading, kept with the text it introduces.
    fn heading(&mut self, text: &str) {
        let lines = wrap(text, HEADING_SIZE, true, COLUMN_WIDTH);
        let own = lines.len() as f64 * HEADING_LEADING;
        // The first body line is required too: a heading alone at the foot of a
        // page says nothing about what follows it on the next one.
        self.need(HEADING_SPACE_ABOVE + own + BODY_LEADING);
        if !self.page_is_empty() {
            self.y -= HEADING_SPACE_ABOVE;
        }
        for line in &lines {
            self.put(line, HEADING_SIZE, true);
            self.y -= HEADING_LEADING;
        }
        self.y -= HEADING_SPACE_BELOW;
    }

    /// Body text, wrapped and broken across pages.
    fn body(&mut self, text: &str) {
        // An embedded newline becomes a line break in the layout rather than a
        // byte in the string: a literal LF is legal in a PDF string but draws
        // nothing, and a line that does not advance the cursor is a line drawn
        // on top of the one before it.
        for paragraph in text.split('\n') {
            let wrapped = wrap(paragraph, BODY_SIZE, false, COLUMN_WIDTH);
            if wrapped.is_empty() {
                // An empty line is the caller asking for a gap. Keep it, but do
                // not leave it as the last thing on a page.
                self.need(BODY_LEADING);
                self.y -= BODY_LEADING;
                continue;
            }
            for line in wrapped {
                self.need(BODY_LEADING);
                self.put(&line, BODY_SIZE, false);
                self.y -= BODY_LEADING;
            }
        }
    }

    /// The rule op: a little air, a hairline, a little more air.
    fn rule(&mut self) {
        self.need(RULE_GAP_ABOVE + RULE_GAP_BELOW);
        self.y -= RULE_GAP_ABOVE;
        self.hairline(0.5, 0.55);
        self.y -= RULE_GAP_BELOW;
    }

    /// A picture fitted to the column, with its caption underneath.
    fn picture(&mut self, rgb: Vec<u8>, width: u32, height: u32, caption: &str) {
        if expected_rgb_len(width, height) != Some(rgb.len()) {
            // `Report::image` refuses this buffer, so the path is dead through
            // the public API. Dropping the picture keeps the file honest if a
            // future caller finds another way in: an image dictionary that lies
            // about its data is worse than a missing image.
            return;
        }

        let index = self.pictures.len();
        let name = format!("Im{}", index + 1);
        self.pictures.push(Picture { rgb, width, height });

        let caption_lines = wrap(caption, CAPTION_SIZE, false, COLUMN_WIDTH);
        let caption_height = if caption_lines.is_empty() {
            0.0
        } else {
            PICTURE_GAP + caption_lines.len() as f64 * CAPTION_LEADING
        };

        // Fit the column first, then what a page can hold once the caption is
        // paid for: an image taller than the text block would push its own
        // caption onto the next page, where it labels nothing.
        let mut draw_width = COLUMN_WIDTH;
        let mut draw_height = draw_width * f64::from(height) / f64::from(width);
        let max_height = (CONTENT_HEIGHT - caption_height).max(MIN_PICTURE_HEIGHT);
        if draw_height > max_height {
            draw_height = max_height;
            draw_width = draw_height * f64::from(width) / f64::from(height);
        }

        self.need(draw_height + caption_height);
        let top = self.y;
        let bottom = top - draw_height;
        // A picture narrower than the column is centred: a tall strip pushed to
        // the left edge with 400 pt of white beside it reads as a mistake.
        let x = MARGIN + (COLUMN_WIDTH - draw_width) / 2.0;
        let stream = format!(
            "q {} 0 0 {} {} {} cm /{name} Do Q\n",
            num(draw_width),
            num(draw_height),
            num(x),
            num(bottom)
        );
        self.page().content.extend_from_slice(stream.as_bytes());
        self.page().images.push(index);
        self.y = bottom;

        if caption_height > 0.0 {
            self.y -= PICTURE_GAP;
            for line in &caption_lines {
                self.put(line, CAPTION_SIZE, false);
                self.y -= CAPTION_LEADING;
            }
        }
        self.y -= PICTURE_GAP;
    }
}

// Object numbers. The five at the head are fixed, then every page brings its
// page object and its content stream, then one XObject per picture. There are
// no gaps: a reader walks the xref table by number and a missing one is a
// broken file, not an empty slot.
const CATALOG: usize = 1;
const PAGES: usize = 2;
const FONT_BODY: usize = 3;
const FONT_BOLD: usize = 4;
const INFO: usize = 5;

/// The object number of the first page; its content stream is the next one.
const FIRST_PAGE: usize = INFO + 1;

/// The object number of page `index`; its content stream is the next one.
fn page_object(index: usize) -> usize {
    FIRST_PAGE + 2 * index
}

fn content_object(index: usize) -> usize {
    FIRST_PAGE + 2 * index + 1
}

/// The object number of picture `index`, after every page's pair.
fn picture_object(pages: usize, index: usize) -> usize {
    FIRST_PAGE + 2 * pages + index
}

/// The file under construction, with the offset of every object written so far.
struct Pdf {
    out: Vec<u8>,
    /// `offsets[n]` is where object `n` begins; index 0 is unused.
    offsets: Vec<usize>,
}

impl Pdf {
    fn new(objects: usize) -> Self {
        Pdf {
            out: b"%PDF-1.4\n".to_vec(),
            offsets: vec![0; objects + 1],
        }
    }

    fn object(&mut self, number: usize, body: &[u8]) {
        self.offsets[number] = self.out.len();
        self.out
            .extend_from_slice(format!("{number} 0 obj\n").as_bytes());
        self.out.extend_from_slice(body);
        self.out.extend_from_slice(b"\nendobj\n");
    }

    /// A stream object: a dictionary with `/Length` naming the exact payload.
    fn stream_object(&mut self, number: usize, extra: &str, data: &[u8]) {
        self.offsets[number] = self.out.len();
        self.out.extend_from_slice(
            format!(
                "{number} 0 obj\n<< {extra}/Length {} >>\nstream\n",
                data.len()
            )
            .as_bytes(),
        );
        self.out.extend_from_slice(data);
        // The EOL before `endstream` is the marker's, not the payload's: the
        // `/Length` above counts the bytes between `stream` and this line, which
        // is what the reader slices on.
        self.out.extend_from_slice(b"\nendstream\nendobj\n");
    }

    /// The xref table, trailer and end marker.
    fn finish(mut self) -> Vec<u8> {
        let objects = self.offsets.len() - 1;
        let xref_at = self.out.len();
        let mut table = format!("xref\n0 {}\n0000000000 65535 f \n", objects + 1);
        // Object 0 is the free-list head this writer never uses, so it is not in
        // `offsets`: every entry after the dummy one belongs to one object.
        for offset in self.offsets.iter().skip(1) {
            // Every entry is exactly twenty bytes: ten of offset, space, five of
            // generation, space, the in-use letter, space, newline. A reader
            // slices the table by that width, so the padding is not cosmetic.
            table.push_str(&format!("{offset:010} 00000 n \n"));
        }
        self.out.extend_from_slice(table.as_bytes());
        self.out.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root {CATALOG} 0 R /Info {INFO} 0 R >>\nstartxref\n{xref_at}\n%%EOF",
                objects + 1
            )
            .as_bytes(),
        );
        self.out
    }
}

/// The whole file: header, objects, xref, trailer.
fn serialise(title: &str, pages: &[Page], pictures: &[Picture]) -> Vec<u8> {
    let mut pdf = Pdf::new(FIRST_PAGE - 1 + 2 * pages.len() + pictures.len());

    pdf.object(
        CATALOG,
        format!("<< /Type /Catalog /Pages {PAGES} 0 R >>").as_bytes(),
    );

    let kids: Vec<String> = (0..pages.len())
        .map(|index| format!("{} 0 R", page_object(index)))
        .collect();
    pdf.object(
        PAGES,
        format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            kids.join(" "),
            pages.len()
        )
        .as_bytes(),
    );

    // Declared once and referenced by every page's resource dictionary; the
    // encoding is named because the text carries WinAnsi bytes for accents,
    // degrees and the squared suffix on an area.
    pdf.object(
        FONT_BODY,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    );
    pdf.object(
        FONT_BOLD,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    );

    // The title in the reader's window and in its document properties, which is
    // where a client looks for the file they were sent. No date: a report must
    // come out byte-identical when the same survey is rendered twice.
    let mut info = b"<< /Title ".to_vec();
    push_text_string(&mut info, title);
    info.extend_from_slice(b" /Producer ");
    push_literal(&mut info, "SiteSurveyor engine");
    info.extend_from_slice(b" >>");
    pdf.object(INFO, &info);

    for (index, page) in pages.iter().enumerate() {
        // Each page carries its own resource dictionary: both fonts, which
        // every page may draw text with, and only the pictures this page draws,
        // named `/Im1` upward by the picture's position in the report.
        let mut resources = format!("<< /Font << /F1 {FONT_BODY} 0 R /F2 {FONT_BOLD} 0 R >>");
        if !page.images.is_empty() {
            let xobjects: Vec<String> = page
                .images
                .iter()
                .map(|&picture| {
                    format!(
                        "/Im{} {} 0 R",
                        picture + 1,
                        picture_object(pages.len(), picture)
                    )
                })
                .collect();
            resources.push_str(" /XObject << ");
            resources.push_str(&xobjects.join(" "));
            resources.push_str(" >>");
        }
        resources.push_str(" >>");
        let body = format!(
            "<< /Type /Page /Parent {PAGES} 0 R /MediaBox [0 0 {} {}] /Resources {resources} /Contents {} 0 R >>",
            num(PAGE_WIDTH),
            num(PAGE_HEIGHT),
            content_object(index)
        );
        pdf.object(page_object(index), body.as_bytes());
        pdf.stream_object(content_object(index), "", &page.content);
    }

    for (index, picture) in pictures.iter().enumerate() {
        let prefix = format!(
            "/Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8 ",
            picture.width, picture.height
        );
        pdf.stream_object(picture_object(pages.len(), index), &prefix, &picture.rgb);
    }

    pdf.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A synthetic raster: a diagonal ramp, so a transposed, truncated or
    /// shifted buffer would not match the bytes that were handed over.
    fn gradient(width: u32, height: u32) -> Vec<u8> {
        let mut rgb = Vec::with_capacity((width * height * 3) as usize);
        for y in 0..height {
            for x in 0..width {
                rgb.push(((x * 5 + y) % 251) as u8);
                rgb.push(((y * 7 + x) % 241) as u8);
                rgb.push(((x * 3 + y * 11) % 233) as u8);
            }
        }
        rgb
    }

    fn text(doc: &[u8]) -> String {
        String::from_utf8_lossy(doc).to_string()
    }

    fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
        haystack
            .windows(needle.len())
            .position(|window| window == needle)
    }

    /// Every stream payload in file order.
    fn streams(doc: &[u8]) -> Vec<Vec<u8>> {
        let mut out = Vec::new();
        let mut from = 0;
        while let Some(at) = find(&doc[from..], b"\nstream\n") {
            let begin = from + at + b"\nstream\n".len();
            let end = begin + find(&doc[begin..], b"\nendstream").expect("a stream ends");
            out.push(doc[begin..end].to_vec());
            from = end;
        }
        out
    }

    /// The xref offsets, object 0 first, read back out of the table.
    fn xref(doc: &str) -> Vec<usize> {
        let start = doc.find("\nxref\n").expect("an xref table") + 1;
        let mut lines = doc[start..].split('\n');
        assert_eq!(lines.next(), Some("xref"));
        let mut header = lines.next().expect("a subsection header").split(' ');
        assert_eq!(header.next(), Some("0"), "the table starts at object 0");
        let count: usize = header
            .next()
            .expect("a count")
            .parse()
            .expect("a count in digits");
        let mut offsets = Vec::with_capacity(count);
        for number in 0..count {
            let entry = lines.next().expect("one entry per object");
            assert_eq!(entry.len(), 19, "object {number}: {entry:?}");
            let tail = if number == 0 {
                " 65535 f "
            } else {
                " 00000 n "
            };
            assert_eq!(&entry[10..], tail, "object {number}: {entry:?}");
            offsets.push(entry[..10].parse().expect("ten digits of offset"));
        }
        offsets
    }

    #[derive(Debug)]
    struct Run {
        x: f64,
        y: f64,
        size: f64,
        bold: bool,
        text: String,
    }

    /// The literal string as it was laid out, escapes removed.
    fn unescape(bytes: &[u8]) -> String {
        let mut out = Vec::with_capacity(bytes.len());
        let mut index = 0;
        while index < bytes.len() {
            if bytes[index] == b'\\' {
                index += 1;
                if index == bytes.len() {
                    break;
                }
            }
            out.push(bytes[index]);
            index += 1;
        }
        String::from_utf8_lossy(&out).to_string()
    }

    /// Every text run the pages draw, in the order they draw it.
    ///
    /// Only the page content streams are parsed: the writer emits them before
    /// the picture objects, and an image payload is arbitrary bytes that could
    /// spell anything.
    fn runs(doc: &[u8]) -> Vec<Run> {
        let pages = text(doc).matches("/Type /Page ").count();
        let mut out = Vec::new();
        for stream in streams(doc).into_iter().take(pages) {
            let mut from = 0;
            while let Some(at) = find(&stream[from..], b"BT ") {
                let block = &stream[from + at + 3..];
                let end = find(block, b" Tj ET").expect("a closed text object");
                let block = &block[..end];
                let td = find(block, b" Td ").expect("a positioned run");
                let header = String::from_utf8_lossy(&block[..td]).to_string();
                let fields: Vec<&str> = header.split_whitespace().collect();
                assert_eq!(fields.len(), 5, "a text header: {header:?}");
                assert_eq!(fields[2], "Tf");
                let literal = &block[td + b" Td ".len()..];
                assert_eq!(literal.first(), Some(&b'('), "a literal string follows");
                out.push(Run {
                    x: fields[3].parse().expect("an x"),
                    y: fields[4].parse().expect("a y"),
                    size: fields[1].parse().expect("a size"),
                    bold: fields[0] == "/F2",
                    text: unescape(&literal[1..literal.len() - 1]),
                });
                from += at + 3 + end + b" Tj ET".len();
            }
        }
        out
    }

    #[test]
    fn the_document_opens_with_the_header_and_closes_with_the_marker() {
        let mut report = Report::new("Header and trailer");
        report.heading("Location");
        report.line("Plot 12, Tsumeb district, on the eastern boundary.");
        let doc = report.into_pdf();
        assert!(doc.starts_with(b"%PDF-1.4\n"), "{:?}", &doc[..8]);
        assert!(doc.ends_with(b"%%EOF"));
        assert!(doc.len() > 512, "a whole file, not a stub: {}", doc.len());

        let surface = text(&doc);
        assert!(surface.contains("/Type /Catalog"));
        assert!(surface.contains("/Root 1 0 R"));
        assert_eq!(surface.matches("/Type /Pages").count(), 1);

        // `startxref` names the byte the `xref` keyword sits at, or a reader
        // that follows it reads a page of text as a table.
        let xref_at = surface.find("\nxref\n").expect("an xref table") + 1;
        let tail = &surface[surface.find("startxref").expect("a startxref")..];
        let declared: usize = tail["startxref\n".len()..]
            .lines()
            .next()
            .expect("a line after startxref")
            .parse()
            .expect("an offset in digits");
        assert_eq!(declared, xref_at);
    }

    #[test]
    fn every_xref_offset_points_at_its_object() {
        let mut report = Report::new("Offsets");
        report.heading("Layers");
        report.line("Sentinel-2 L2A, ten dates, cloud below a fifth.");
        report.rule();
        report
            .image(&gradient(6, 4), 6, 4, "The AOI, north up.")
            .expect("a 6x4 image");
        let doc = report.into_pdf();
        let surface = text(&doc);
        let offsets = xref(&surface);

        assert!(
            offsets.len() > 5,
            "catalog, pages, fonts, info: {}",
            offsets.len()
        );
        assert_eq!(offsets[0], 0, "object 0 is the free head");
        for (number, offset) in offsets.iter().enumerate().skip(1) {
            let tail = &doc[*offset..];
            let opening = format!("{number} 0 obj\n");
            assert!(
                tail.starts_with(opening.as_bytes()),
                "object {number} at {offset} opens with {:?}",
                String::from_utf8_lossy(&tail[..tail.len().min(opening.len())])
            );
        }
        // Objects are written in number order, so offsets strictly increase and
        // a gap in the numbering would show up as a step that is not one.
        assert!(offsets[1..].windows(2).all(|pair| pair[0] < pair[1]));

        let size: usize = surface
            .split("/Size ")
            .nth(1)
            .and_then(|rest| rest.split_whitespace().next())
            .expect("a /Size")
            .parse()
            .expect("/Size in digits");
        assert_eq!(size, offsets.len(), "/Size counts the free head too");
    }

    #[test]
    fn every_stream_length_names_its_payload_exactly() {
        let mut report = Report::new("Lengths");
        report.line("A line long enough to carry a few words of body text.");
        report
            .image(&gradient(3, 2), 3, 2, "A small map.")
            .expect("a 3x2 image");
        let doc = report.into_pdf();

        let mut from = 0;
        let mut checked = 0;
        while let Some(at) = find(&doc[from..], b"/Length ") {
            let at = from + at;
            let digits = &doc[at + b"/Length ".len()..];
            let end = digits
                .iter()
                .position(|byte| !byte.is_ascii_digit())
                .expect("digits end");
            let declared: usize = std::str::from_utf8(&digits[..end])
                .expect("ascii digits")
                .parse()
                .expect("a length");
            let stream_at = at + find(&doc[at..], b"\nstream\n").expect("a stream");
            let begin = stream_at + b"\nstream\n".len();
            let after = begin + declared;
            assert_eq!(
                &doc[after..after + b"\nendstream".len()],
                b"\nendstream",
                "the declared length ends the payload"
            );
            assert!(declared > 0, "no empty stream is written here");
            from = after;
            checked += 1;
        }
        assert_eq!(checked, 2, "one page content stream and one picture");
    }

    #[test]
    fn the_page_tree_counts_the_pages_it_lists() {
        let mut report = Report::new("Many pages");
        for index in 0..120 {
            report.line(&format!(
                "Note {index}: the road reserve along the eastern boundary is unmapped."
            ));
        }
        let doc = report.into_pdf();
        let surface = text(&doc);
        let declared: usize = surface
            .split("/Count ")
            .nth(1)
            .and_then(|rest| rest.split_whitespace().next())
            .expect("a /Count")
            .parse()
            .expect("/Count in digits");
        let pages = surface.matches("/Type /Page ").count();
        assert_eq!(declared, pages);
        assert!(pages > 2, "120 notes do not fit on two pages: {pages}");
        assert_eq!(surface.matches(" /Contents ").count(), pages);
        assert_eq!(surface.matches(" /Parent 2 0 R").count(), pages);
    }

    #[test]
    fn a_long_body_paginates_and_never_crosses_the_right_margin() {
        let mut report = Report::new("Field notes");
        for index in 1..=200 {
            report.line(&format!(
                "{index}. The northern transect was walked on foot because the track was too wet for the vehicle."
            ));
        }
        let doc = report.into_pdf();
        let pages = text(&doc).matches("/Type /Page ").count();
        assert!(pages > 1, "200 notes run past one page: {pages}");

        let column_right = MARGIN + COLUMN_WIDTH;
        let drawn = runs(&doc);
        assert!(drawn.len() >= 200, "every note reaches the page");
        for run in &drawn {
            let right = run.x + advance(&run.text, run.size, run.bold);
            assert!(
                right <= column_right + 0.01,
                "{:?} ends at {right}, past {column_right}",
                run.text
            );
            assert!(
                run.y >= MARGIN && run.y <= PAGE_HEIGHT - MARGIN,
                "{:?} sits at {} outside the margins",
                run.text,
                run.y
            );
        }
    }

    #[test]
    fn parentheses_and_backslashes_are_escaped_in_literal_strings() {
        let mut report = Report::new("Escaping");
        report.line("C:\\raw\\dem (2024) \r\nnext line\u{7}");
        let doc = report.into_pdf();
        let surface = text(&doc);
        assert!(
            surface.contains(r"(C:\\raw\\dem \(2024\))"),
            "the literal string carries the escapes"
        );
        assert!(
            !surface.contains('\r'),
            "no carriage return reaches the file"
        );
        assert!(!surface.contains('\u{7}'), "control characters are dropped");

        // The escapes belong to the syntax, not to the text: read back, the line
        // is what the surveyor typed. The trailing space before the carriage
        // return is gone because the line was wrapped, which is what wrapping
        // does to the end of a line.
        let drawn: Vec<String> = runs(&doc).into_iter().map(|run| run.text).collect();
        assert!(
            drawn.contains(&"C:\\raw\\dem (2024)".to_string()),
            "{drawn:?}"
        );
        assert!(drawn.contains(&"next line".to_string()), "{drawn:?}");
    }

    #[test]
    fn the_punctuation_winansi_carries_keeps_its_byte() {
        let mut report = Report::new("Punctuation");
        report.line("Centre -19.50123, 17.20123 — 10 m cell, €4 a hectare, 3 µm, 0.86 km²");
        report.line("A character the fonts lack: \u{2603}");
        let doc = report.into_pdf();

        // The em dash and the euro sign are single WinAnsi bytes, which is what
        // /WinAnsiEncoding on the font objects promises a reader.
        let mut expected = b"Centre -19.50123, 17.20123 ".to_vec();
        expected.push(0x97);
        expected.extend_from_slice(b" 10 m cell, ");
        expected.push(0x80);
        expected.extend_from_slice(b"4 a hectare, 3 \xb5m, 0.86 km\xb2");
        assert!(
            find(&doc, &expected).is_some(),
            "the WinAnsi bytes are written"
        );

        // A snowman has no glyph in the base-14 fonts and no WinAnsi byte.
        assert!(find(&doc, b"(A character the fonts lack: ?)").is_some());
    }

    #[test]
    fn the_document_title_is_a_utf16_text_string() {
        // The information dictionary is not font-encoded: an em dash there is
        // U+2014 behind a byte-order mark, not WinAnsi's 0x97, which
        // PDFDocEncoding reads as Š.
        let mut report = Report::new("—");
        report.line("x");
        let surface = text(&report.into_pdf());
        assert!(surface.contains("/Title <FEFF2014>"), "{surface:.200}");
        assert!(surface.contains("/Producer (SiteSurveyor engine)"));
    }

    #[test]
    fn an_image_whose_buffer_disagrees_with_its_size_is_refused() {
        let mut report = Report::new("Refusals");
        let error = report
            .image(&[0u8; 11], 2, 2, "one byte short")
            .expect_err("11 bytes cannot be 2x2 RGB");
        assert!(error.contains("12"), "{error}");
        assert!(error.contains("11"), "{error}");

        let error = report
            .image(&[], 0, 4, "no pixels")
            .expect_err("a zero-width image is not a page");
        assert!(error.contains("0x4"), "{error}");

        // A refusal leaves the report usable, not half-written.
        report
            .image(&gradient(2, 2), 2, 2, "four pixels")
            .expect("2x2 is 12 bytes");
        let surface = text(&report.into_pdf());
        assert!(surface.contains("/Width 2"));
    }

    #[test]
    fn a_picture_becomes_a_device_rgb_image_of_the_source_size() {
        let pixels = gradient(40, 30);
        let mut report = Report::new("The map");
        report
            .image(&pixels, 40, 30, "Land cover, firm ground.")
            .expect("a 40x30 image");
        let doc = report.into_pdf();
        let surface = text(&doc);

        assert!(surface.contains("/Subtype /Image"));
        assert!(surface.contains("/ColorSpace /DeviceRGB"));
        assert!(surface.contains("/BitsPerComponent 8"));
        assert!(surface.contains("/Width 40"));
        assert!(surface.contains("/Height 30"));
        assert!(!surface.contains("/Filter"), "raw RGB, no filter");
        assert!(surface.contains("(Land cover, firm ground.)"));
        // The pixels are stored as they arrived, byte for byte.
        assert!(
            find(&doc, &pixels).is_some(),
            "the RGB buffer is the payload"
        );
    }

    #[test]
    fn a_picture_taller_than_the_page_is_scaled_to_fit_with_its_caption() {
        let mut report = Report::new("A tall strip");
        report
            .image(
                &gradient(10, 600),
                10,
                600,
                "A north-south strip of the riparian buffer.",
            )
            .expect("a 10x600 image");
        let doc = report.into_pdf();
        let surface = text(&doc);

        let at = surface.find(" cm /Im1 Do").expect("the picture is drawn");
        let from = surface[..at].rfind("q ").expect("a saved state") + 2;
        let placed: Vec<f64> = surface[from..at]
            .split_whitespace()
            .map(|number| number.parse().expect("a matrix number"))
            .collect();
        assert_eq!(placed.len(), 6, "a placement matrix: {placed:?}");
        let (drawn_width, drawn_height) = (placed[0], placed[3]);
        assert!(
            (drawn_width / drawn_height - 10.0 / 600.0).abs() < 1e-3,
            "the aspect ratio is kept: {drawn_width}x{drawn_height}"
        );
        assert!(
            drawn_height <= CONTENT_HEIGHT,
            "the picture fits a page: {drawn_height}"
        );
        assert!(drawn_height >= MIN_PICTURE_HEIGHT);

        // The caption sits under the picture, not beside it or on it.
        let caption = runs(&doc)
            .into_iter()
            .find(|run| run.text.starts_with("A north-south strip"))
            .expect("the caption is drawn");
        assert!(caption.y < placed[5], "{} < {}", caption.y, placed[5]);
    }

    #[test]
    fn a_picture_that_does_not_fit_starts_a_new_page() {
        let mut report = Report::new("Where it goes");
        for index in 0..40 {
            report.line(&format!("Note {index}."));
        }
        report
            .image(&gradient(30, 20), 30, 20, "The map.")
            .expect("a 30x20 image");
        let doc = report.into_pdf();
        let streams = streams(&doc);

        assert_eq!(text(&doc).matches("/Type /Page ").count(), 2);
        // Content streams come first, in page order, so the picture belongs to
        // whichever of the two draws it.
        assert!(!text(&streams[0]).contains("/Im1 Do"), "page one is full");
        assert!(text(&streams[1]).contains("/Im1 Do"), "page two carries it");
    }

    #[test]
    fn a_report_with_no_ops_is_one_title_page() {
        let doc = Report::new("Nothing to report").into_pdf();
        let surface = text(&doc);
        assert!(doc.starts_with(b"%PDF-1.4"));
        assert!(doc.ends_with(b"%%EOF"));
        assert_eq!(surface.matches("/Type /Page ").count(), 1);
        assert!(surface.contains("(Nothing to report)"));
        assert!(
            surface.contains("/Title <FEFF"),
            "the title is a text string"
        );
        let offsets = xref(&surface);
        assert!(offsets[1..].iter().all(|offset| *offset > 0));
    }

    #[test]
    fn wrapping_breaks_on_words_and_cuts_what_cannot_break() {
        let sentence = "the northern boundary of the concession follows a seasonal wetland \
                        where the track becomes a footpath in the rainy season";
        let lines = wrap(sentence, BODY_SIZE, false, COLUMN_WIDTH);
        assert!(lines.len() > 1, "{lines:?}");
        for line in &lines {
            assert!(advance(line, BODY_SIZE, false) <= COLUMN_WIDTH, "{line:?}");
        }
        assert_eq!(lines.join(" "), sentence);

        let glued = "x".repeat(400);
        let lines = wrap(&glued, BODY_SIZE, false, COLUMN_WIDTH);
        assert!(lines.len() > 1, "a word wider than the column is cut");
        assert_eq!(lines.concat(), glued, "no character is lost");
        for line in &lines {
            assert!(advance(line, BODY_SIZE, false) <= COLUMN_WIDTH);
        }
    }
}
