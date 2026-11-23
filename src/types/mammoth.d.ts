declare module 'mammoth' {
  export function extractRawText(input: {
    buffer: Buffer;
  }): Promise<{ value: string; messages: Array<{ type: string; message: string }> }>;
  export function convertToHtml(input: {
    buffer: Buffer;
  }): Promise<{ value: string; messages: Array<{ type: string; message: string }> }>;
}
