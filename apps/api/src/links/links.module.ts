import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { UploadsModule } from '../uploads/uploads.module.js';
import { HttpLinkFetcher, LINK_FETCHER, type LinkFetcher } from './link-fetcher.js';
import { LinkPreviewsService } from './link-previews.service.js';

/**
 * Link cards (ADR 0024). The fetcher is the one piece that leaves the machine: null where cards
 * are switched off (`LINK_PREVIEWS`; on by default in development only, because every request
 * it makes shows the server's own address to a site a member chose).
 */
@Module({
  imports: [UploadsModule],
  providers: [
    LinkPreviewsService,
    {
      provide: LINK_FETCHER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): LinkFetcher | null => {
        const setting = config.get('LINK_PREVIEWS', { infer: true });
        const on =
          setting === undefined
            ? config.get('NODE_ENV', { infer: true }) === 'development'
            : setting === 'on';
        if (!on) {
          new Logger('LinksModule').log('Link cards are switched off (LINK_PREVIEWS)');
          return null;
        }
        // Says who is asking and where to find us, as a well-behaved fetcher does.
        const site = config.get('WEB_URL', { infer: true });
        return new HttpLinkFetcher(`BeSoBot/1.0 (link preview; +${site})`);
      },
    },
  ],
  exports: [LinkPreviewsService],
})
export class LinksModule {}
