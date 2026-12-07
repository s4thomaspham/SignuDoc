import {
  createTransport,
  type SendMailOptions,
  type Transporter,
} from "nodemailer";

import { readEnv, type EnvSource } from "../utils/env.ts";
import { type EmailAddresses } from "./email-addresses.ts";
import type {
  EmailDeliveryResult,
  EmailService,
  TransactionalEmailMessage,
} from "./email.ts";
import { assertServiceConfig } from "./service-config.ts";

// EMAIL_DRIVER=smtp: mail goes out through an SMTP relay of the operator's
// choosing (for example a Google Workspace account with an App Password)
// instead of Resend.
//
//   SMTP_HOST, SMTP_USER, SMTP_PASSWORD   required
//   SMTP_PORT                             465 (implicit TLS, the default) or 587 (STARTTLS)
//   SMTP_FROM                             sender address when none is set in Settings; defaults to SMTP_USER

export const SMTP_ENV_KEYS = [
  "SMTP_HOST",
  "SMTP_USER",
  "SMTP_PASSWORD",
] as const;

type SmtpTransport = Pick<Transporter, "sendMail">;

export function resolveSmtpSenderAddress(env: EnvSource): string | undefined {
  return readEnv(env, "SMTP_FROM") ?? readEnv(env, "SMTP_USER");
}

function createSmtpTransport(env: EnvSource): SmtpTransport {
  const port = Number(readEnv(env, "SMTP_PORT") ?? "465");

  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`SMTP_PORT "${readEnv(env, "SMTP_PORT")}" is not a port.`);
  }

  return createTransport({
    auth: {
      pass: readEnv(env, "SMTP_PASSWORD"),
      user: readEnv(env, "SMTP_USER"),
    },
    host: readEnv(env, "SMTP_HOST"),
    port,
    requireTLS: port !== 465,
    secure: port === 465,
  });
}

function toMailOptions(
  message: TransactionalEmailMessage,
  config: EmailAddresses,
  envelopeFrom: string | undefined,
): SendMailOptions {
  return {
    attachments: message.attachments?.map((attachment) => ({
      content: Buffer.from(
        attachment.content.buffer,
        attachment.content.byteOffset,
        attachment.content.byteLength,
      ),
      contentType: attachment.contentType,
      filename: attachment.filename,
    })),
    envelope: envelopeFrom ? { from: envelopeFrom, to: message.to } : undefined,
    from: config.senderAddress,
    headers: { "X-SignuDoc-Template": message.template },
    html: message.htmlBody,
    replyTo: message.replyTo ?? config.supportAddress ?? undefined,
    subject: message.subject,
    text: message.textBody,
    to: message.to,
  };
}

export function createSmtpEmailService(
  env: EnvSource,
  resolveAddresses: () => Promise<EmailAddresses>,
  transport?: SmtpTransport,
): EmailService {
  if (!transport) {
    assertServiceConfig("email", SMTP_ENV_KEYS, env);
  }

  let smtp = transport;
  const getTransport = () => (smtp ??= createSmtpTransport(env));
  const envelopeFrom = readEnv(env, "SMTP_USER");

  async function send(
    message: TransactionalEmailMessage,
    config: EmailAddresses,
  ): Promise<EmailDeliveryResult> {
    const info = await getTransport().sendMail(
      toMailOptions(message, config, envelopeFrom),
    );
    const accepted = (info.accepted ?? []).map(String);
    const rejected = (info.rejected ?? []).map(String);

    if (accepted.length === 0) {
      throw new Error(
        `The SMTP server refused the message to ${message.to}: ${info.response ?? "no response"}`,
      );
    }

    return { accepted, messageId: info.messageId, rejected };
  }

  return {
    async send(message) {
      return send(message, await resolveAddresses());
    },

    async sendBatch(messages) {
      if (messages.some((message) => message.attachments?.length)) {
        throw new Error("Messages with attachments must be sent one by one.");
      }

      const config = await resolveAddresses();
      const results: EmailDeliveryResult[] = [];

      for (const message of messages) {
        results.push(await send(message, config));
      }

      return results;
    },
  };
}
