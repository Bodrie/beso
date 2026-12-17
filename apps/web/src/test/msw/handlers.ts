import { achievementHandlers } from './achievements';
import { activityHandlers } from './activities';
import { adminHandlers } from './admin';
import { conversationHandlers } from './conversations';
import { authHandlers } from './auth';
import { inviteHandlers } from './invites';
import { notificationHandlers } from './notifications';
import { passkeyHandlers } from './passkeys';
import { postHandlers } from './posts';
import { pushHandlers } from './push';
import { gameHandlers } from './games';
import { storyHandlers } from './stories';
import { tagHandlers } from './tags';
import { userHandlers } from './users';

export { apiError, unauthorized } from './auth';
export {
  mockDb,
  resetMockDb as resetMocks,
  seedFollow,
  seedPosts,
  seedStory,
  signedInAs,
} from './db';

// Order matters: posts handlers own `/users/:userId/posts`, users handlers own `/users/:id`.
export const handlers = [
  ...authHandlers,
  ...passkeyHandlers,
  ...achievementHandlers,
  ...postHandlers,
  ...storyHandlers,
  ...gameHandlers,
  ...userHandlers,
  ...activityHandlers,
  ...notificationHandlers,
  ...adminHandlers,
  ...conversationHandlers,
  ...tagHandlers,
  ...pushHandlers,
  ...inviteHandlers,
];
