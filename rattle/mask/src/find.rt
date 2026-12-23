//! 見つけ方（masking.md 3〜5 章）。どの関数も、読み替えた後の文字を見る。
//!
//! 数字と区切りに同じ文字はないので、すき間を取れるだけ取ってから次の数字を見れば、やり直しは要らない。

#[derive(Clone, Copy)]
pub enum Kind {
    Phone,
    Email,
    Postal,
}

/// 見つけた範囲。`start` 以上 `end` 未満。
pub struct Found {
    pub kind: Kind,
    pub start: usize,
    pub end: usize,
}

/// 全角の英数字、記号、空白を半角にする。1 文字は 1 文字のままなので、位置は変わらない。
pub fn narrow(c: char) -> char {
    match c {
        '\u{3000}' => ' ',
        '\u{ff01}'..='\u{ff5e}' => match char::from_u32(c as u32 - 0xfee0) {
            Some(half) => half,
            None => c,
        },
        _ => c,
    }
}

fn is_hyphen(c: char) -> bool {
    matches!(c, '-' | '\u{2010}'..='\u{2015}' | '\u{2212}' | '\u{30fc}' | '\u{ff70}')
}

fn is_separator(c: char) -> bool {
    is_hyphen(c) || matches!(c, ' ' | '(' | ')' | 'の' | '、' | ',' | '.')
}

fn is_local(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '%' | '+' | '-')
}

fn is_label(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '-'
}

/// 位置 `at` の文字。終わりより後ろは、どの決まりにも合わない文字にする。
fn char_at(text: &[char], at: usize) -> char {
    if at < text.len() { text[at] } else { '\0' }
}

fn digit_at(text: &[char], at: usize) -> bool {
    char_at(text, at).is_ascii_digit()
}

fn skip_gap(text: &[char], from: usize) -> usize {
    let mut at = from;
    while at < from + 3 && is_separator(char_at(text, at)) {
        at += 1;
    }
    at
}

/// `from` から、数字 `count` 個。間にすき間があってよい。最後の数字の直後を返す。
fn loose_digits(text: &[char], from: usize, count: usize) -> Option<usize> {
    let mut at = from;
    let mut left = count;
    while left > 0 {
        if !digit_at(text, at) {
            return None;
        }
        at += 1;
        left -= 1;
        if left > 0 {
            at = skip_gap(text, at);
        }
    }
    Some(at)
}

/// `from` から、続いた数字 `count` 個。
fn solid_digits(text: &[char], from: usize, count: usize) -> Option<usize> {
    let mut at = from;
    while at < from + count {
        if !digit_at(text, at) {
            return None;
        }
        at += 1;
    }
    Some(at)
}

/// 範囲の直後が数字なら、合わない。
fn unless_digit(text: &[char], end: Option<usize>) -> Option<usize> {
    match end {
        Some(at) if !digit_at(text, at) => Some(at),
        _ => None,
    }
}

/// 直前が、数字でも、数字の後のハイフン類か `.` でもない。
fn starts_fresh(text: &[char], at: usize) -> bool {
    if at == 0 {
        return true;
    }
    let before = text[at - 1];
    if before.is_ascii_digit() {
        return false;
    }
    !(at >= 2 && text[at - 2].is_ascii_digit() && (is_hyphen(before) || before == '.'))
}

fn email(text: &[char], start: usize) -> Option<usize> {
    if start > 0 && is_local(text[start - 1]) {
        return None;
    }
    let mut at = start;
    while is_local(char_at(text, at)) {
        at += 1;
    }
    if at == start || char_at(text, at) != '@' {
        return None;
    }
    at += 1;
    let mut end = at;
    while is_label(char_at(text, end)) {
        end += 1;
    }
    if end == at {
        return None;
    }
    let mut labels: usize = 1;
    while char_at(text, end) == '.' && is_label(char_at(text, end + 1)) {
        end += 1;
        while is_label(char_at(text, end)) {
            end += 1;
        }
        labels += 1;
    }
    if labels >= 2 { Some(end) } else { None }
}

/// `0`、`[5-9]`、`0`、数字 8 個の携帯電話の形で、最初の `0` を除いた部分。
fn mobile_rest(text: &[char], from: usize) -> Option<usize> {
    if !matches!(char_at(text, from), '5'..='9') {
        return None;
    }
    let zero = skip_gap(text, from + 1);
    if char_at(text, zero) != '0' {
        return None;
    }
    unless_digit(text, loose_digits(text, from, 10))
}

/// `[1-9]` と数字 8 個。
fn landline_rest(text: &[char], from: usize) -> Option<usize> {
    if !matches!(char_at(text, from), '1'..='9') {
        return None;
    }
    unless_digit(text, loose_digits(text, from, 9))
}

fn rest(text: &[char], from: usize) -> Option<usize> {
    match mobile_rest(text, from) {
        Some(end) => Some(end),
        None => landline_rest(text, from),
    }
}

fn abroad(text: &[char], start: usize) -> Option<usize> {
    if char_at(text, start) != '+' || char_at(text, start + 1) != '8' || char_at(text, start + 2) != '1' {
        return None;
    }
    let mut at = skip_gap(text, start + 3);
    if char_at(text, at) == '0' {
        at = skip_gap(text, at + 1);
    }
    rest(text, at)
}

fn plain_mobile(text: &[char], start: usize) -> Option<usize> {
    if char_at(text, start) != '0'
        || !matches!(char_at(text, start + 1), '5'..='9')
        || char_at(text, start + 2) != '0'
    {
        return None;
    }
    let middle = solid_digits(text, skip_gap(text, start + 3), 4)?;
    unless_digit(text, solid_digits(text, skip_gap(text, middle), 4))
}

/// `〒` か `郵便番号` の後に、つなぎの文字が 0〜3 文字。
fn has_lead(text: &[char], start: usize) -> bool {
    let mut at = start;
    let mut joins: usize = 0;
    while joins < 3 && at > 0 && matches!(text[at - 1], ' ' | 'は' | 'が' | ':' | '、') {
        at -= 1;
        joins += 1;
    }
    if at >= 1 && text[at - 1] == '〒' {
        return true;
    }
    at >= 4 && text[at - 4] == '郵' && text[at - 3] == '便' && text[at - 2] == '番' && text[at - 1] == '号'
}

fn postal(text: &[char], start: usize) -> Option<usize> {
    let mark = solid_digits(text, start, 3)?;
    let c = char_at(text, mark);
    if !is_hyphen(c) && c != 'の' {
        return None;
    }
    let end = unless_digit(text, solid_digits(text, mark + 1, 4))?;
    if is_hyphen(char_at(text, end)) && digit_at(text, end + 1) {
        return None;
    }
    Some(end)
}

fn loose_phone(text: &[char], start: usize) -> Option<usize> {
    if char_at(text, start) != '0' {
        return None;
    }
    rest(text, skip_gap(text, start + 1))
}

/// `start` から始まるものを、masking.md 4 章の表の順に試す。
pub fn find(text: &[char], start: usize) -> Option<Found> {
    if let Some(end) = email(text, start) {
        return Some(Found { kind: Kind::Email, start, end });
    }
    if let Some(end) = abroad(text, start) {
        return Some(Found { kind: Kind::Phone, start, end });
    }
    if !digit_at(text, start) {
        return None;
    }
    let fresh = starts_fresh(text, start);
    if fresh {
        if let Some(end) = plain_mobile(text, start) {
            return Some(Found { kind: Kind::Phone, start, end });
        }
    }
    if has_lead(text, start) {
        if let Some(end) = unless_digit(text, loose_digits(text, start, 7)) {
            return Some(Found { kind: Kind::Postal, start, end });
        }
    }
    if fresh {
        if let Some(end) = postal(text, start) {
            return Some(Found { kind: Kind::Postal, start, end });
        }
        if let Some(end) = loose_phone(text, start) {
            return Some(Found { kind: Kind::Phone, start, end });
        }
    }
    None
}

/// 同じ値かどうかを比べる形（5 章）。
pub fn key(found: &Found, text: &[char]) -> String {
    let mut key = String::new();
    let mut at = found.start;
    if let Kind::Email = found.kind {
        while at < found.end {
            key.push(text[at].to_ascii_lowercase());
            at += 1;
        }
        return key;
    }
    if text[at] == '+' {
        // `+81` と、その次の数字が `0` ならそれも除き、先頭に `0` を付ける。
        at = skip_gap(text, at + 3);
        if char_at(text, at) == '0' {
            at += 1;
        }
        key.push('0');
    }
    while at < found.end {
        if text[at].is_ascii_digit() {
            key.push(text[at]);
        }
        at += 1;
    }
    key
}

fn word_at(text: &[char], at: usize, word: &str) -> bool {
    let mut at = at;
    for c in word.chars() {
        if char_at(text, at) != c {
            return false;
        }
        at += 1;
    }
    true
}

fn mark_at(text: &[char], start: usize, name: &str) -> bool {
    if !word_at(text, start, name) {
        return false;
    }
    let first = start + name.len(); // 名前は半角だけ
    let mut at = first;
    while digit_at(text, at) {
        at += 1;
    }
    at > first && char_at(text, at) == ']'
}

/// `[PHONE_1]` のような目印が、読み替える前の文字にあるか。
pub fn has_mark(text: &[char]) -> bool {
    let mut at: usize = 0;
    while at < text.len() {
        if text[at] == '['
            && (mark_at(text, at, "[PHONE_") || mark_at(text, at, "[EMAIL_") || mark_at(text, at, "[POSTAL_"))
        {
            return true;
        }
        at += 1;
    }
    false
}
