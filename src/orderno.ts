/**
 * Order numbers like CNY-7K3F: short enough to say over the phone, random enough not to guess.
 * The alphabet drops 0/O, 1/I/L and U, which people mix up. 4 characters from 30 = 810,000 combos.
 */
export const ORDER_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";

export function makeOrderNo(prefix: string, random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  let code = "";
  // Rejection sampling keeps every character equally likely (256 isn't a multiple of 30).
  const limit = 256 - (256 % ORDER_ALPHABET.length);
  while (code.length < 4) {
    for (const b of random(8)) {
      if (b < limit && code.length < 4) code += ORDER_ALPHABET[b % ORDER_ALPHABET.length];
    }
  }
  return prefix + "-" + code;
}

export const ORDER_NO_RE = new RegExp("^[A-Z0-9]{1,6}-[" + ORDER_ALPHABET + "]{4}$");
