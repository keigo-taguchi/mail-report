//! 本体との受け渡し（docs/rattle/interface.md の版 1）。
//!
//! 失敗の返事に入れるのは、エラーの名前と行番号だけ。入力の文字を持つ値は Failure に入れない。

use std::collections::BTreeSet;
use std::io::{self, Read, Write};
use std::process::ExitCode;

const MAX_INPUT: usize = 1_048_576;
const MAX_OUTPUT: usize = 4_194_304;
const MAX_ID: usize = 64;

#[derive(Clone, Copy)]
pub enum Fault {
    BadUtf8,
    BadFormat,
    BadId,
    DuplicateId,
    AlreadyMasked,
    InconsistentCount,
    MissingNow,
    TooLarge,
    UnsupportedVersion,
    WrongOperation,
    Internal,
}

impl Fault {
    fn name(self) -> &'static str {
        match self {
            Fault::BadUtf8 => "bad_utf8",
            Fault::BadFormat => "bad_format",
            Fault::BadId => "bad_id",
            Fault::DuplicateId => "duplicate_id",
            Fault::AlreadyMasked => "already_masked",
            Fault::InconsistentCount => "inconsistent_count",
            Fault::MissingNow => "missing_now",
            Fault::TooLarge => "too_large",
            Fault::UnsupportedVersion => "unsupported_version",
            Fault::WrongOperation => "wrong_operation",
            Fault::Internal => "internal",
        }
    }

    fn status(self) -> u8 {
        match self {
            Fault::TooLarge => 11,
            Fault::UnsupportedVersion | Fault::WrongOperation => 12,
            Fault::Internal => 20,
            _ => 10,
        }
    }
}

struct Failure {
    fault: Fault,
    line: usize, // 入力全体の問題は 0
}

fn at<T>(line: usize, result: Result<T, Fault>) -> Result<T, Failure> {
    match result {
        Ok(value) => Ok(value),
        Err(fault) => Err(Failure { fault, line }),
    }
}

/// 依頼の形。
pub struct Shape {
    pub operation: &'static str,
    /// `REC` の行の項目の数。`REC` と id も数える。
    pub fields: usize,
    pub max_records: usize,
}

/// 1 つの機能。
pub trait Operation {
    fn shape(&self) -> Shape;

    /// `REC` を 1 行受け取る。`fields` は id の後の項目で、数は確かめてある。
    fn take(&mut self, id: &str, fields: &[&str]) -> Result<(), Fault>;

    /// 返事の 2 行目から後ろ。
    fn finish(self) -> Result<String, Fault>;
}

fn split<'a>(line: &'a str, separator: char) -> Vec<&'a str> {
    let mut parts = Vec::new();
    for part in line.split(separator) {
        parts.push(part);
    }
    parts
}

fn fields_of<'a>(line: &'a str) -> Result<Vec<&'a str>, Fault> {
    for &byte in line.as_bytes() {
        if byte < 0x20 && byte != b'\t' {
            return Err(Fault::BadFormat);
        }
    }
    Ok(split(line, '\t'))
}

fn is_id(id: &str) -> bool {
    for &byte in id.as_bytes() {
        if !(byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-') {
            return false;
        }
    }
    1 <= id.len() && id.len() <= MAX_ID
}

fn check_header(line: &str, operation: &str) -> Result<(), Fault> {
    let head = fields_of(line)?;
    if head.len() != 3 || head[0] != "MRIO" {
        return Err(Fault::BadFormat);
    }
    if head[1] != "1" {
        return Err(Fault::UnsupportedVersion);
    }
    if head[2] != operation {
        return Err(Fault::WrongOperation);
    }
    Ok(())
}

fn read_request<O: Operation>(operation: &mut O, raw: &[u8]) -> Result<(), Failure> {
    let shape = operation.shape();
    if raw.len() > MAX_INPUT {
        return at(0, Err(Fault::TooLarge));
    }
    let Ok(text) = std::str::from_utf8(raw) else {
        return at(0, Err(Fault::BadUtf8));
    };
    if text.starts_with('\u{feff}') {
        return at(0, Err(Fault::BadFormat));
    }
    let Some(text) = text.strip_suffix('\n') else {
        return at(0, Err(Fault::BadFormat));
    };

    let lines = split(text, '\n');
    at(1, check_header(lines[0], shape.operation))?;

    let mut seen: BTreeSet<&str> = BTreeSet::new();
    let mut count: usize = 0;
    let mut index: usize = 1;
    while index < lines.len() {
        let number = index + 1;
        let fields = at(number, fields_of(lines[index]))?;
        if fields[0] == "END" {
            if fields.len() != 2 || fields[1] != count.to_string().as_str() {
                return at(number, Err(Fault::BadFormat));
            }
            if number != lines.len() {
                return at(number + 1, Err(Fault::BadFormat));
            }
            return Ok(());
        }
        if fields[0] != "REC" || fields.len() != shape.fields {
            return at(number, Err(Fault::BadFormat));
        }
        count += 1;
        if count > shape.max_records {
            return at(number, Err(Fault::TooLarge));
        }
        let id = fields[1];
        if !is_id(id) {
            return at(number, Err(Fault::BadId));
        }
        if !seen.insert(id) {
            return at(number, Err(Fault::DuplicateId));
        }
        at(number, operation.take(id, &fields[2..]))?;
        index += 1;
    }
    at(0, Err(Fault::BadFormat)) // END がない
}

fn reply<O: Operation>(mut operation: O, raw: &[u8]) -> Result<String, Failure> {
    read_request(&mut operation, raw)?;
    let name = operation.shape().operation;
    let body = at(0, operation.finish())?;
    let mut out = String::from("MRIO\t1\t");
    out.push_str(name);
    out.push_str("\tok\n");
    out.push_str(&body);
    if out.len() > MAX_OUTPUT {
        return at(0, Err(Fault::Internal));
    }
    Ok(out)
}

fn refusal(name: &str, failure: Failure) -> String {
    let mut out = String::from("MRIO\t1\t");
    out.push_str(name);
    out.push_str("\terror\nERR\t");
    out.push_str(failure.fault.name());
    out.push('\t');
    out.push_str(&failure.line.to_string());
    out.push_str("\nEND\t0\n");
    out
}

/// 標準入力の依頼に、標準出力へ 1 回で答える。
pub fn serve<O: Operation>(operation: O) -> ExitCode {
    let name = operation.shape().operation;
    let mut raw = Vec::new();
    // 上限より 1 バイト多いところで打ち切る。
    let answer = match io::stdin().take(MAX_INPUT as u64 + 1).read_to_end(&mut raw) {
        Ok(_) => reply(operation, &raw),
        Err(_) => at(0, Err(Fault::Internal)),
    };
    let (out, status) = match answer {
        Ok(out) => (out, 0),
        Err(failure) => {
            let status = failure.fault.status();
            (refusal(name, failure), status)
        }
    };
    let mut stdout = io::stdout();
    if stdout.write_all(out.as_bytes()).is_err() || stdout.flush().is_err() {
        return ExitCode::from(Fault::Internal.status());
    }
    ExitCode::from(status)
}
