const MAX_PASSWORD_BYTES = 72
const encoder = new TextEncoder()

export const passwordLengthMessage = 'Use a password of at most 72 UTF-8 bytes. Some characters take up more than one byte.'

export function fitsPasswordLimit(password: string): boolean {
  return encoder.encode(password).byteLength <= MAX_PASSWORD_BYTES
}
