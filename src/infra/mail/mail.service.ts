import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { CreateEmailResponse, Resend } from 'resend';
import { MailTemplateRenderer } from './mail-template.renderer';
import { SendMailInput } from './mail.types';

export type { MailTemplate, SendMailInput } from './mail.types';

@Injectable()
export class MailService {
  private readonly resend: Resend | null;
  private readonly provider: string;
  private readonly from: string;
  private readonly templates = new MailTemplateRenderer();

  constructor(
    private readonly config: ConfigService,
    @InjectPinoLogger(MailService.name)
    private readonly logger: PinoLogger,
  ) {
    this.provider = this.config.get<string>('mail.provider') ?? 'resend';
    this.from = this.config.getOrThrow<string>('mail.from');
    const apiKey = this.config.get<string>('mail.apiKey');
    this.resend =
      this.provider === 'resend' && apiKey ? new Resend(apiKey) : null;
  }

  async send(input: SendMailInput): Promise<void> {
    const subject = this.templates.getSubject(input.template);
    const html = this.templates.render(input.template, input.variables);

    if (this.provider === 'noop' || !this.resend) {
      this.logger.info(
        {
          provider: this.provider,
          to: input.to,
          template: input.template,
          subject,
        },
        `[MailService] Skipped send (${this.provider}) → ${input.to} [${input.template}]`,
      );
      return;
    }

    let result: CreateEmailResponse;
    try {
      result = await this.resend.emails.send({
        from: this.from,
        to: input.to,
        subject,
        html,
      });
    } catch (err) {
      this.logger.error(
        {
          err,
          to: input.to,
          template: input.template,
          subject,
          provider: 'resend',
        },
        `[MailService] Network/SDK failure → ${input.to} [${input.template}]`,
      );
      throw new Error(
        `Mail send failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
    }

    if (result.error) {
      this.logger.error(
        {
          err: result.error,
          to: input.to,
          template: input.template,
          subject,
          provider: 'resend',
          statusCode: result.error.statusCode,
          errorName: result.error.name,
        },
        `[MailService] Failed → ${input.to} [${input.template}]`,
      );
      throw new Error(`Mail send failed: ${result.error.message}`);
    }

    this.logger.info(
      {
        to: input.to,
        template: input.template,
        subject,
        provider: 'resend',
        messageId: result.data.id,
      },
      `[MailService] Sent → ${input.to} [${input.template}]`,
    );
  }
}
