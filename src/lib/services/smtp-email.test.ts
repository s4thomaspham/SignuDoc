import assert from "node:assert/strict";
import { test } from "node:test";

import type { SendMailOptions, Transporter } from "nodemailer";

import {
  canSendEmail,
  isEmailNotConnectedError,
  resolveEmailDriver,
} from "./email.ts";
import {
  createSmtpEmailService,
  resolveSmtpSenderAddress,
} from "./smtp-email.ts";

const SMTP_ENV = {
  EMAIL_DRIVER: "smtp",
  SMTP_HOST: "smtp.example.com",
  SMTP_PASSWORD: "app-password",
  SMTP_USER: "noreply@example.com",
};

const ADDRESSES = {
  senderAddress: "Acme <noreply@example.com>",
  supportAddress: "help@example.com",
};

const MESSAGE = {
  subject: "Please sign",
  template: "signing_invitation" as const,
  textBody: "Sign here",
  to: "signer@example.org",
};

function fakeTransport(accepted = true) {
  const sent: SendMailOptions[] = [];

  return {
    sent,
    transport: {
      async sendMail(options: SendMailOptions) {
        sent.push(options);

        return {
          accepted: accepted ? [String(options.to)] : [],
          messageId: `<${sent.length}@example.com>`,
          rejected: accepted ? [] : [String(options.to)],
          response: accepted ? "250 OK" : "550 refused",
        };
      },
    } as unknown as Pick<Transporter, "sendMail">,
  };
}

test("EMAIL_DRIVER=smtp is a known driver", () => {
  assert.equal(resolveEmailDriver({ EMAIL_DRIVER: " SMTP " }), "smtp");
});

test("smtp without its settings counts as email not connected", () => {
  assert.equal(canSendEmail({ EMAIL_DRIVER: "smtp" }), false);
  assert.equal(canSendEmail(SMTP_ENV), true);
  assert.throws(
    () =>
      createSmtpEmailService({ EMAIL_DRIVER: "smtp" }, async () => ADDRESSES),
    (error) => isEmailNotConnectedError(error),
  );
});

test("SMTP_FROM is the default sender, then SMTP_USER", () => {
  assert.equal(resolveSmtpSenderAddress(SMTP_ENV), "noreply@example.com");
  assert.equal(
    resolveSmtpSenderAddress({ ...SMTP_ENV, SMTP_FROM: "sign@example.com" }),
    "sign@example.com",
  );
});

test("send maps the message, attachments and reply-to", async () => {
  const { sent, transport } = fakeTransport();
  const service = createSmtpEmailService(
    SMTP_ENV,
    async () => ADDRESSES,
    transport,
  );
  const pdf = new Uint8Array([37, 80, 68, 70]);

  const result = await service.send({
    ...MESSAGE,
    attachments: [
      { content: pdf, contentType: "application/pdf", filename: "a.pdf" },
    ],
  });

  assert.deepEqual(result.accepted, ["signer@example.org"]);
  assert.equal(sent[0].from, "Acme <noreply@example.com>");
  assert.equal(sent[0].replyTo, "help@example.com");
  assert.deepEqual(sent[0].envelope, {
    from: "noreply@example.com",
    to: "signer@example.org",
  });
  const [attachment] = sent[0].attachments ?? [];
  assert.deepEqual([...(attachment.content as Buffer)], [...pdf]);
});

test("a refused recipient fails the send", async () => {
  const { transport } = fakeTransport(false);
  const service = createSmtpEmailService(
    SMTP_ENV,
    async () => ADDRESSES,
    transport,
  );

  await assert.rejects(service.send(MESSAGE), /refused the message/);
});

test("sendBatch sends each message in turn", async () => {
  const { sent, transport } = fakeTransport();
  const service = createSmtpEmailService(
    SMTP_ENV,
    async () => ADDRESSES,
    transport,
  );

  const results = await service.sendBatch([
    MESSAGE,
    { ...MESSAGE, to: "second@example.org" },
  ]);

  assert.equal(results.length, 2);
  assert.deepEqual(
    sent.map((message) => message.to),
    ["signer@example.org", "second@example.org"],
  );
});
