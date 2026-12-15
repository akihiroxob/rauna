import type { OutgoingMessage } from "../application/send-message.js";

export function linePush(token: string) {
  return async (recipient: string, { text, retryKey }: OutgoingMessage) => {
    const response = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(3500),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Line-Retry-Key": retryKey,
      },
      body: JSON.stringify({ to: recipient, messages: [{ type: "text", text }] }),
    });
    return response.ok || (response.status === 409 && response.headers.has("x-line-accepted-request-id"));
  };
}
