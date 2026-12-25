export async function pseudonymizeChatSender(
  secret: string,
  channelType: string,
  channelId: string,
  userId: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${channelType}:${channelId}:${userId}`),
  );
  const token = [...new Uint8Array(signature)]
    .slice(0, 12)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `member-${token}`;
}
