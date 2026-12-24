//! 開封率の集計（docs/rattle/aggregation.md）。小数型は使わない。

use std::process::ExitCode;
use wire::{Fault, Operation, Shape};

const MAX_COUNT: u64 = 1_000_000;
const MAX_SUM: u64 = 10_000_000;

#[derive(Clone, Copy)]
struct Counts {
    delivered: u64,
    opens: u64,
    clicks: u64,
}

const NOTHING: Counts = Counts { delivered: 0, opens: 0, clicks: 0 };

struct Aggregate {
    now: Counts,
    past: Counts,
    has_now: bool,
}

/// `0` か、`0` で始まらない 1〜9 桁の半角数字。
fn count(text: &str) -> Result<u64, Fault> {
    let digits = text.as_bytes();
    if digits.is_empty() || digits.len() > 9 || (digits[0] == b'0' && digits.len() > 1) {
        return Err(Fault::BadFormat);
    }
    let mut value: u64 = 0;
    for &digit in digits {
        if !digit.is_ascii_digit() {
            return Err(Fault::BadFormat);
        }
        value = value * 10 + (digit - b'0') as u64;
    }
    Ok(value)
}

/// 0.1 を 1 とした整数を、小数第 1 位まで書く。
fn tenths(value: u64) -> String {
    let mut text = (value / 10).to_string();
    text.push('.');
    text.push_str(&(value % 10).to_string());
    text
}

fn rate(part: u64, whole: u64) -> String {
    if whole == 0 {
        return String::from("-");
    }
    tenths((2000 * part + whole) / (2 * whole))
}

/// 丸める前の率どうしの差。
fn diff(part: u64, whole: u64, past_part: u64, past_whole: u64) -> String {
    if whole == 0 || past_whole == 0 {
        return String::from("-");
    }
    let (now, past) = (part * past_whole, past_part * whole);
    let gap = if now > past { now - past } else { past - now };
    let both = whole * past_whole;
    let size = (2000 * gap + both) / (2 * both);
    let mut text = String::new();
    if size > 0 {
        text.push(if now > past { '+' } else { '-' });
    }
    text.push_str(&tenths(size));
    text
}

fn value(out: &mut String, name: &str, text: &str) {
    out.push_str("VAL\t");
    out.push_str(name);
    out.push('\t');
    out.push_str(text);
    out.push('\n');
}

impl Operation for Aggregate {
    fn shape(&self) -> Shape {
        Shape { operation: "aggregate", fields: 6, max_records: 1_000 }
    }

    fn take(&mut self, _id: &str, fields: &[&str]) -> Result<(), Fault> {
        let is_now = fields[0] == "now";
        if !is_now && fields[0] != "past" {
            return Err(Fault::BadFormat);
        }
        let delivered = count(fields[1])?;
        let opens = count(fields[2])?;
        let clicks = count(fields[3])?;
        if delivered > MAX_COUNT || opens > MAX_COUNT || clicks > MAX_COUNT {
            return Err(Fault::TooLarge);
        }
        if opens > delivered || clicks > delivered {
            return Err(Fault::InconsistentCount);
        }
        let old = if is_now { self.now } else { self.past };
        let sum = Counts {
            delivered: old.delivered + delivered,
            opens: old.opens + opens,
            clicks: old.clicks + clicks,
        };
        if sum.delivered > MAX_SUM {
            return Err(Fault::TooLarge);
        }
        if is_now {
            self.now = sum;
            self.has_now = true;
        } else {
            self.past = sum;
        }
        Ok(())
    }

    fn finish(self) -> Result<String, Fault> {
        if !self.has_now {
            return Err(Fault::MissingNow);
        }
        let (now, past) = (self.now, self.past);
        let mut out = String::new();
        value(&mut out, "now_delivered", &now.delivered.to_string());
        value(&mut out, "now_opens", &now.opens.to_string());
        value(&mut out, "now_clicks", &now.clicks.to_string());
        value(&mut out, "past_delivered", &past.delivered.to_string());
        value(&mut out, "past_opens", &past.opens.to_string());
        value(&mut out, "past_clicks", &past.clicks.to_string());
        value(&mut out, "now_open_rate", &rate(now.opens, now.delivered));
        value(&mut out, "now_click_rate", &rate(now.clicks, now.delivered));
        value(&mut out, "past_open_rate", &rate(past.opens, past.delivered));
        value(&mut out, "past_click_rate", &rate(past.clicks, past.delivered));
        value(&mut out, "open_diff", &diff(now.opens, now.delivered, past.opens, past.delivered));
        value(&mut out, "click_diff", &diff(now.clicks, now.delivered, past.clicks, past.delivered));
        out.push_str("END\t12\n");
        Ok(out)
    }
}

fn main() -> ExitCode {
    wire::serve(Aggregate { now: NOTHING, past: NOTHING, has_now: false })
}
