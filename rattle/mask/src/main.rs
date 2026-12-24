//! 個人情報マスク（docs/rattle/masking.md）。

mod find;

use find::{Found, Kind};
use std::collections::BTreeMap;
use std::process::ExitCode;
use wire::{Fault, Operation, Shape};

const MAX_TEXT: usize = 65_536;

/// 1 つの種類の、そろえた値と連番。
struct Numbers(BTreeMap<String, usize>);

impl Numbers {
    fn new() -> Numbers {
        Numbers(BTreeMap::new())
    }

    fn of(&mut self, key: String) -> usize {
        if let Some(&number) = self.0.get(&key) {
            return number;
        }
        let number = self.0.len() + 1;
        self.0.insert(key, number);
        number
    }
}

struct Mask {
    phones: Numbers,
    emails: Numbers,
    postals: Numbers,
    records: usize,
    out: String,
}

fn unescape(field: &str) -> Result<String, Fault> {
    let mut text = String::new();
    let mut escaped = false;
    for c in field.chars() {
        if escaped {
            text.push(match c {
                '\\' => '\\',
                't' => '\t',
                'n' => '\n',
                'r' => '\r',
                _ => return Err(Fault::BadFormat),
            });
            escaped = false;
        } else if c == '\\' {
            escaped = true;
        } else {
            text.push(c);
        }
    }
    if escaped {
        return Err(Fault::BadFormat);
    }
    Ok(text)
}

fn push_escaped(out: &mut String, c: char) {
    match c {
        '\\' => out.push_str("\\\\"),
        '\t' => out.push_str("\\t"),
        '\n' => out.push_str("\\n"),
        '\r' => out.push_str("\\r"),
        _ => out.push(c),
    }
}

impl Mask {
    fn push_mark(&mut self, found: &Found, plain: &[char]) {
        let key = find::key(found, plain);
        let (name, number) = match found.kind {
            Kind::Phone => ("[PHONE_", self.phones.of(key)),
            Kind::Email => ("[EMAIL_", self.emails.of(key)),
            Kind::Postal => ("[POSTAL_", self.postals.of(key)),
        };
        self.out.push_str(name);
        self.out.push_str(&number.to_string());
        self.out.push(']');
    }
}

impl Operation for Mask {
    fn shape(&self) -> Shape {
        Shape { operation: "mask", fields: 3, max_records: 5_000 }
    }

    fn take(&mut self, id: &str, fields: &[&str]) -> Result<(), Fault> {
        let text = unescape(fields[0])?;
        if text.len() > MAX_TEXT {
            return Err(Fault::TooLarge);
        }
        let mut original: Vec<char> = Vec::new();
        let mut plain: Vec<char> = Vec::new();
        for c in text.chars() {
            original.push(c);
            plain.push(find::narrow(c));
        }
        if find::has_mark(&original) {
            return Err(Fault::AlreadyMasked);
        }

        self.records += 1;
        self.out.push_str("REC\t");
        self.out.push_str(id);
        self.out.push('\t');
        let mut at: usize = 0;
        while at < original.len() {
            match find::find(&plain, at) {
                Some(found) => {
                    self.push_mark(&found, &plain);
                    at = found.end;
                }
                None => {
                    push_escaped(&mut self.out, original[at]);
                    at += 1;
                }
            }
        }
        self.out.push('\n');
        Ok(())
    }

    fn finish(self) -> Result<String, Fault> {
        let mut out = self.out;
        out.push_str("END\t");
        out.push_str(&self.records.to_string());
        out.push('\t');
        out.push_str(&self.phones.0.len().to_string());
        out.push('\t');
        out.push_str(&self.emails.0.len().to_string());
        out.push('\t');
        out.push_str(&self.postals.0.len().to_string());
        out.push('\n');
        Ok(out)
    }
}

fn main() -> ExitCode {
    wire::serve(Mask {
        phones: Numbers::new(),
        emails: Numbers::new(),
        postals: Numbers::new(),
        records: 0,
        out: String::new(),
    })
}
