/** WhatsApp helpers: phone normalisation and wa.me deep links (no API, no account needed). */

/**
 * "+65 9123 4567" -> "6591234567". A bare 8-digit Singapore number gets 65 in front.
 * Returns null for anything that can't be a phone number.
 */
export function normaliseWhatsapp(input: string): string | null {
  const digits = input.replace(/[^\d]/g, "");
  if (/^[3689]\d{7}$/.test(digits)) return "65" + digits;
  if (/^\d{9,15}$/.test(digits)) return digits;
  return null;
}

/** https://wa.me/6591234567?text=... opens a chat with the message typed in, ready to send. */
export function whatsappLink(phoneDigits: string, message: string): string {
  return "https://wa.me/" + phoneDigits + "?text=" + encodeURIComponent(message);
}
