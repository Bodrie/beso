import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module.js';
import type { Env } from '../config/env.js';
import { EmailModule } from '../email/email.module.js';
import { GOOGLE_CLIENT, type GoogleClient, HttpGoogleClient } from './google.client.js';
import { GoogleController } from './google.controller.js';
import { GoogleService } from './google.service.js';

@Module({
  imports: [AuthModule, EmailModule],
  controllers: [GoogleController],
  providers: [
    GoogleService,
    {
      // Null without an OAuth client in the environment: Google sign-in is then off (ADR 0028).
      provide: GOOGLE_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): GoogleClient | null => {
        const clientId = config.get('GOOGLE_CLIENT_ID', { infer: true });
        const clientSecret = config.get('GOOGLE_CLIENT_SECRET', { infer: true });
        return clientId && clientSecret ? new HttpGoogleClient(clientId, clientSecret) : null;
      },
    },
  ],
})
export class GoogleModule {}
