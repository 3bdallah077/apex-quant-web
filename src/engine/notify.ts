/**
 * Notification channel for emitted setups and triggered alerts.
 * Telegram is used when TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are configured;
 * otherwise the notification is recorded as skipped (never silently dropped:
 * the caller stores the same content in signal_journal / alert_events).
 */
export type NotifyResult = {
  sent: boolean;
  channel: "telegram" | "none";
  detail: string;
};

export async function notifyTelegram(text: string): Promise<NotifyResult> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat)
    return {
      sent: false,
      channel: "none",
      detail: "TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not configured",
    };
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chat,
        text: text.slice(0, 4000),
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const body = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: { message_id?: number };
    };
    if (!r.ok || !body.ok)
      return {
        sent: false,
        channel: "telegram",
        detail: `telegram error: ${body.description ?? r.status}`,
      };
    return {
      sent: true,
      channel: "telegram",
      detail: `telegram message_id ${body.result?.message_id ?? "?"}`,
    };
  } catch (error) {
    return {
      sent: false,
      channel: "telegram",
      detail: `telegram failed: ${error instanceof Error ? error.message.slice(0, 60) : "error"}`,
    };
  }
}
