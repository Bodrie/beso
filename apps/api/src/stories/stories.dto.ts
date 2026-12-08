import {
  createStorySchema,
  storyFeedSchema,
  storyGroupSchema,
  storySchema,
} from '@beso/shared/stories';
import { createZodDto } from 'nestjs-zod';

export class CreateStoryDto extends createZodDto(createStorySchema) {}
export class StoryDto extends createZodDto(storySchema) {}
export class StoryGroupDto extends createZodDto(storyGroupSchema) {}
export class StoryFeedDto extends createZodDto(storyFeedSchema) {}
