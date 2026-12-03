// Kept apart from render.ts so theme.ts can throw it without an import cycle.
// `code` is a short fixed reason, so errors can be counted without storing user text.
export class RenderError extends Error {
  code: string;
  constructor(message: string, code = 'invalid') {
    super(message);
    this.code = code;
  }
}
