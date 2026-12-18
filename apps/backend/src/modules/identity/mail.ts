import nodemailer from "nodemailer";

export function createIdentityMailer() {
  if (process.env.PAYFLOW_DISABLE_IDENTITY_EMAIL === "1") {
    return async (_email: string, _subject: string, _text: string): Promise<void> => {
      throw new Error("Identity email delivery is disabled in this deployment");
    };
  }
  const { SMTP_URL, IDENTITY_EMAIL_FROM } = process.env;
  if (!SMTP_URL || !IDENTITY_EMAIL_FROM) {
    throw new Error("Set SMTP_URL and IDENTITY_EMAIL_FROM");
  }
  const transport = nodemailer.createTransport(SMTP_URL);

  return async (email: string, subject: string, text: string) => {
    try {
      const result = await transport.sendMail({
        from: IDENTITY_EMAIL_FROM,
        to: [{ name: "", address: email }],
        subject,
        text,
      });
      if (result.accepted.length !== 1) throw new Error("Recipient rejected");
    } catch {
      throw new Error("Identity email delivery failed");
    }
  };
}
