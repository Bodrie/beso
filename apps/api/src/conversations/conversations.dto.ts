import {
  CONVERSATION_SEARCH_MAX_LENGTH,
  MESSAGE_SEARCH_MAX_LENGTH,
  MESSAGE_SEARCH_MIN_LENGTH,
  addMembersSchema,
  conversationsQuerySchema,
  createGroupSchema,
  editMessageSchema,
  messageReactionInputSchema,
  messagesQuerySchema,
  renameGroupSchema,
  sendMessageSchema,
  setGroupPictureSchema,
  setMemberRoleSchema,
  uuidSchema,
} from '@beso/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export class SendMessageDto extends createZodDto(sendMessageSchema) {}
export class EditMessageDto extends createZodDto(editMessageSchema) {}
export class MessageReactionDto extends createZodDto(messageReactionInputSchema) {}
/**
 * `through` (R24) asks for everything from the cursor back to that message in one answer, for a
 * thread that jumps to a pinned or found message it has not loaded; `limit` does not apply.
 */
const threadQuerySchema = z.object({
  ...messagesQuerySchema.shape,
  through: z.optional(uuidSchema),
});
export type ThreadQuery = z.infer<typeof threadQuerySchema>;
export class MessagesQueryDto extends createZodDto(threadQuerySchema) {}

const messageSearchQuerySchema = z.object({
  ...messagesQuerySchema.shape,
  q: z.string().trim().min(MESSAGE_SEARCH_MIN_LENGTH).max(MESSAGE_SEARCH_MAX_LENGTH),
});
export type MessageSearchQuery = z.infer<typeof messageSearchQuerySchema>;
export class MessageSearchQueryDto extends createZodDto(messageSearchQuerySchema) {}
/** `q` narrows the list to chats whose title or other members match (R22). */
const conversationListQuerySchema = z.object({
  ...conversationsQuerySchema.shape,
  q: z.string().trim().max(CONVERSATION_SEARCH_MAX_LENGTH).optional(),
});
export type ConversationListQuery = z.infer<typeof conversationListQuerySchema>;
export class ConversationsQueryDto extends createZodDto(conversationListQuerySchema) {}
export class CreateGroupDto extends createZodDto(createGroupSchema) {}
export class AddMembersDto extends createZodDto(addMembersSchema) {}
export class RenameGroupDto extends createZodDto(renameGroupSchema) {}
export class SetMemberRoleDto extends createZodDto(setMemberRoleSchema) {}
export class SetGroupPictureDto extends createZodDto(setGroupPictureSchema) {}
export class MessageParamsDto extends createZodDto(
  z.object({ id: uuidSchema, messageId: uuidSchema }),
) {}
export class MemberParamsDto extends createZodDto(
  z.object({ id: uuidSchema, userId: uuidSchema }),
) {}
