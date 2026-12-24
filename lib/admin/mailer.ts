/** Sends mail through Gmail SMTP with an app password (free; nothing else to sign up for). Server only. */
import nodemailer from "nodemailer";

export interface OutgoingMail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export type SendMail = (mail: OutgoingMail) => Promise<void>;

export function mailerConfigured(): boolean {
  return Boolean(process.env.SMTP_USER && process.env.SMTP_APP_PASSWORD);
}

export const sendMail: SendMail = async (mail) => {
  const user = process.env.SMTP_USER;
  // Google shows app passwords in groups of four; spaces are not part of it
  const pass = process.env.SMTP_APP_PASSWORD?.replace(/\s+/g, "");
  if (!user || !pass) throw new Error("SMTP_USER and SMTP_APP_PASSWORD are not set");
  const transport = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user, pass },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
  });
  try {
    await transport.sendMail({ from: { name: "Daari", address: user }, ...mail });
  } finally {
    transport.close();
  }
};
