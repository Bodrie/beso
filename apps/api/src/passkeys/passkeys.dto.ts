import {
  addPasskeySchema,
  passkeyListSchema,
  passkeyOptionsRequestSchema,
  passkeyOptionsSchema,
  passkeySchema,
  passkeySignInSchema,
} from '@beso/shared/passkeys';
import { createZodDto } from 'nestjs-zod';

export class PasskeyOptionsRequestDto extends createZodDto(passkeyOptionsRequestSchema) {}
export class AddPasskeyDto extends createZodDto(addPasskeySchema) {}
export class PasskeySignInDto extends createZodDto(passkeySignInSchema) {}
export class PasskeyDto extends createZodDto(passkeySchema) {}
export class PasskeyListDto extends createZodDto(passkeyListSchema) {}
export class PasskeyOptionsDto extends createZodDto(passkeyOptionsSchema) {}
