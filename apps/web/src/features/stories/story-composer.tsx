import {
  STORY_BACKGROUNDS,
  STORY_TEXT_MAX_LENGTH,
  type StoryBackground,
} from '@beso/shared/stories';
import { cn } from 'cn';
import { ImagePlusIcon, Loader2Icon, XIcon } from 'lucide-react';
import { type ChangeEvent, Suspense, lazy, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CharacterCounter } from '@/components/character-counter';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { describeImageProblem, useImageUpload } from '@/features/uploads/use-image-upload';
import { STORY_GROUNDS, STORY_GROUND_NAMES } from './story-grounds';
import { StorySurface } from './story-surface';
import { useCreateStory } from './use-stories';

// The cropper is the heaviest part and only needed once a picture was chosen.
const ImageCropper = lazy(() => import('@/features/uploads/image-cropper'));

/**
 * A new story (ADR 0026): a few words on a ground the member picks, or a picture framed the way
 * a phone held upright shows it (the cropper's 9:16), with a line under it if they like. The
 * preview is the story as it will show.
 */
export function StoryComposer({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [background, setBackground] = useState<StoryBackground>(STORY_BACKGROUNDS[0]);
  const [cropping, setCropping] = useState<{ file: File; url: string } | null>(null);
  const upload = useImageUpload('story');
  const create = useCreateStory();
  const fileRef = useRef<HTMLInputElement>(null);
  const textId = useId();
  const groundId = useId();

  const { state } = upload;
  const picture = state.status === 'idle' ? null : state;
  const words = text.trim();
  const remaining = STORY_TEXT_MAX_LENGTH - text.length;
  const ready = state.status === 'ready' || (picture === null && words.length > 0);
  const busy = state.status === 'uploading' || create.isPending;

  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const problem = describeImageProblem(file);
    if (problem) toast.error(problem);
    else setCropping({ file, url: URL.createObjectURL(file) });
  };
  const stopCropping = () => {
    if (cropping) URL.revokeObjectURL(cropping.url);
    setCropping(null);
  };
  const useCropped = (file: File) => {
    stopCropping();
    const problem = upload.select(file);
    if (problem) toast.error(problem);
  };

  const share = () => {
    if (!ready || busy || remaining < 0) return;
    create.mutate(
      state.status === 'ready'
        ? { imageKey: state.upload.key, ...(words ? { text: words } : {}) }
        : { text: words, background },
      { onSuccess: onClose },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New story</DialogTitle>
          <DialogDescription>
            A picture or a few words. It shows for a day to everyone who can see your posts.
          </DialogDescription>
        </DialogHeader>

        {cropping ? (
          <Suspense fallback={<Skeleton className="h-96 w-full rounded-lg" />}>
            <ImageCropper
              kind="story"
              label="Story picture"
              file={cropping.file}
              src={cropping.url}
              onConfirm={useCropped}
              onCancel={stopCropping}
            />
          </Suspense>
        ) : (
          <div className="space-y-4">
            <div className="relative mx-auto aspect-[9/16] h-72 overflow-hidden rounded-lg border">
              <StorySurface
                story={{
                  image: picture ? { url: picture.previewUrl } : null,
                  text: words || (picture ? null : 'Your words show here'),
                  background,
                }}
                className={cn('size-full', state.status === 'uploading' && 'opacity-60')}
              />
              {state.status === 'uploading' ? (
                <div className="absolute inset-0 flex items-center justify-center">
                  <Loader2Icon className="size-6 animate-spin" aria-hidden="true" />
                  <span className="sr-only">Uploading</span>
                </div>
              ) : null}
            </div>
            {state.status === 'error' ? (
              <p role="alert" className="text-destructive text-sm">
                {state.message}
              </p>
            ) : null}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor={textId}>
                  {picture ? 'A line under the picture (optional)' : 'Your words'}
                </Label>
                <CharacterCounter remaining={remaining} />
              </div>
              <Textarea
                id={textId}
                value={text}
                rows={2}
                aria-invalid={remaining < 0}
                onChange={(event) => setText(event.target.value)}
              />
            </div>

            {picture ? null : (
              <fieldset>
                <legend id={groundId} className="mb-1.5 text-sm font-medium">
                  Background
                </legend>
                <div className="flex flex-wrap gap-2">
                  {STORY_BACKGROUNDS.map((ground) => (
                    <label key={ground} className="cursor-pointer">
                      <input
                        type="radio"
                        name={groundId}
                        value={ground}
                        checked={background === ground}
                        onChange={() => setBackground(ground)}
                        className="peer sr-only"
                      />
                      <span
                        className={cn(
                          'ring-offset-background peer-focus-visible:ring-ring block size-8 rounded-full border peer-checked:ring-2 peer-checked:ring-offset-2 peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2',
                          'peer-checked:ring-foreground',
                          STORY_GROUNDS[ground],
                        )}
                      />
                      <span className="sr-only">{STORY_GROUND_NAMES[ground]}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}

            <div>
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
                className="sr-only"
                tabIndex={-1}
                aria-label="Story picture file"
                onChange={choose}
              />
              {picture ? (
                <Button type="button" variant="outline" size="sm" onClick={() => upload.clear()}>
                  <XIcon /> Remove picture
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileRef.current?.click()}
                >
                  <ImagePlusIcon /> Add a picture
                </Button>
              )}
            </div>
          </div>
        )}

        {cropping ? null : (
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" disabled={!ready || busy || remaining < 0} onClick={share}>
              {create.isPending ? 'Sharing…' : 'Share story'}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
