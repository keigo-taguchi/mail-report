/** 画面にそのまま出してよい説明を持つエラー */
export class UserError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
