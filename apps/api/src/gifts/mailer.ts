import { Inject, Injectable } from '@nestjs/common';
import nodemailer from 'nodemailer';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';

export interface GiftMail {
  to: string;
  buyer: string;
  offerName: string;
  quantity: number;
  claimUrl: string;
  expiresAt: Date;
}

/** Sends the gift claim link. Delivery is mocked: the mail goes to a local catcher (Mailpit), never to a real inbox. */
@Injectable()
export class Mailer {
  private readonly transport: ReturnType<typeof nodemailer.createTransport> | undefined;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    // SHORTCUT: plain SMTP without TLS or login, which is only right for the local mail catcher. Before sending
    // real mail add TLS and credentials (a password file like the other secrets) to this transport.
    this.transport = config.smtpHost
      ? nodemailer.createTransport({ host: config.smtpHost, port: config.smtpPort, ignoreTLS: true, connectionTimeout: 3000, greetingTimeout: 3000, socketTimeout: 5000 })
      : undefined;
  }

  /** Rejects when no mail server is configured or it cannot be reached; the caller decides what that means. */
  async sendGiftMail(mail: GiftMail): Promise<void> {
    if (!this.transport) throw new Error('SMTP_HOST is not set');
    await this.transport.sendMail({
      from: 'DropVault <shop@dropvault.test>',
      to: mail.to,
      subject: `${mail.buyer} sent you a gift on DropVault`,
      text: [
        `${mail.buyer} sent you ${mail.quantity} x ${mail.offerName}.`,
        '',
        'Sign in as the player this gift is for, then open this link to claim it:',
        mail.claimUrl,
        '',
        `The link works once and stops working at ${mail.expiresAt.toISOString()}.`,
      ].join('\n'),
    });
  }
}
