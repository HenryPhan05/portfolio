import * as z from "zod";

const brevoApiKey = process.env.BREVO_API_KEY;
const senderEmail = process.env.BREVO_SENDER_EMAIL;
const senderName = process.env.BREVO_SENDER_NAME;
const contactEmail = process.env.CONTACT_EMAIL;
const attempts = new Map<string, { count: number; resetAt: number }>();

const contactSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254),
  message: z.string().trim().min(1).max(5000),
});

const isRateLimited = (ip: string) => {
  // shortcut: this limit resets per server instance, use shared storage if the site scales horizontally.
  const now = Date.now();
  const attempt = attempts.get(ip);

  if (!attempt || attempt.resetAt <= now) {
    attempts.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 });
    return false;
  }

  attempt.count += 1;
  return attempt.count > 5;
};

const sendEmail = (apiKey: string, payload: Record<string, unknown>) => fetch("https://api.brevo.com/v3/smtp/email", {
  method: "POST",
  headers: {
    accept: "application/json",
    "api-key": apiKey,
    "content-type": "application/json",
  },
  body: JSON.stringify(payload),
});

export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    ?? req.headers.get("x-real-ip")
    ?? "unknown";

  if (isRateLimited(ip)) {
    return Response.json({ error: "Too many messages. Please try again later." }, { status: 429 });
  }

  if (!brevoApiKey || !senderEmail) {
    return Response.json({ error: "Email service is not configured." }, { status: 503 });
  }

  try {
    const parsed = contactSchema.safeParse(await req.json().catch(() => null));

    if (!parsed.success) {
      return Response.json({ error: "Invalid contact form." }, { status: 400 });
    }

    const { name, email, message } = parsed.data;
    const notification = await sendEmail(brevoApiKey, {
      sender: { name: senderName, email: senderEmail },
      to: [{ name: "Henry Phan", email: contactEmail }],
      replyTo: { name, email },
      subject: `New message from ${name.replace(/\s+/g, " ")}`,
      textContent: `Name: ${name}\nEmail: ${email}\n\nMessage:\n${message}`,
    });

    if (!notification.ok) {
      console.error("Unable to send contact notification", notification.status, await notification.text());
      return Response.json({ error: "Unable to send the message." }, { status: 502 });
    }

    const autoReply = await sendEmail(brevoApiKey, {
      sender: { name: senderName, email: senderEmail },
      to: [{ name, email }],
      replyTo: { name: "Henry Phan", email: contactEmail },
      subject: "Thank you for reaching out",
      textContent: `Hi ${name},\n\nThank you for reaching out through my portfolio. I received your message and will get back to you as soon as possible.\n\nBest,\nHenry Phan`,
    });

    if (!autoReply.ok) {
      console.warn("Unable to send contact auto-reply", autoReply.status, await autoReply.text());
    }

    return Response.json({ success: true, autoReplySent: autoReply.ok });
  } catch (error) {
    console.error("Unable to process contact form", error);
    return Response.json({ error: "Cannot send the data" }, { status: 500 });
  }
}
