import { render, screen } from '@testing-library/react';
import { PostImages } from './post-images';

const picture = (width: number | null, height: number | null, name = 'a') => ({
  url: `http://localhost:3000/api/v1/uploads/post/${name}.webp`,
  width,
  height,
});

/** The frame around a single picture shown without a viewer: picture, its box, the frame. */
const frameOf = (img: HTMLElement) => img.parentElement?.parentElement ?? null;
const backdropIn = (container: HTMLElement) => container.querySelector('[data-backdrop]');

describe('PostImages', () => {
  it('shows a single portrait whole across the card, a blurred copy of it at the sides', () => {
    const { container } = render(
      <PostImages images={[picture(1200, 1600)]} alt="Posted by Alice" />,
    );

    const img = screen.getByRole('img', { name: 'Posted by Alice' });
    // The frame keeps the picture's proportions up to the height limit, so its space is held
    // before the file arrives; the picture is fitted inside it, never cut.
    expect(frameOf(img)?.style.aspectRatio).toBe('1200 / 1600');
    expect(frameOf(img)?.style.maxHeight).toBe('32rem');
    expect(img).toHaveClass('object-contain');
    const backdrop = backdropIn(container);
    expect(backdrop).toHaveAttribute('src', img.getAttribute('src'));
    expect(backdrop).toHaveAttribute('aria-hidden', 'true');
  });

  it('leaves the copy out where the picture always fills the frame', () => {
    const { container } = render(
      <PostImages images={[picture(1600, 900)]} alt="Posted by Alice" />,
    );

    expect(screen.getByRole('img', { name: 'Posted by Alice' })).toBeInTheDocument();
    expect(backdropIn(container)).toBeNull();
  });

  it('takes the height limit it is given, and a low one narrows even a landscape', () => {
    const { container } = render(
      <PostImages images={[picture(1600, 900)]} alt="Posted by Alice" maxHeightRem={16} />,
    );

    const img = screen.getByRole('img', { name: 'Posted by Alice' });
    expect(frameOf(img)?.style.maxHeight).toBe('16rem');
    expect(backdropIn(container)).not.toBeNull();
  });

  it('lets a picture without a stored size find its own width under the limit', () => {
    const { container } = render(
      <PostImages images={[picture(null, null)]} alt="Posted by Alice" />,
    );

    const img = screen.getByRole('img', { name: 'Posted by Alice' });
    expect(img.style.maxHeight).toBe('32rem');
    expect(frameOf(img)?.style.aspectRatio).toBe('');
    expect(backdropIn(container)).toBeNull();
  });

  it('puts two to four pictures in the grid, each one opening the viewer', () => {
    const onOpen = vi.fn();
    render(
      <PostImages
        images={[picture(1200, 1600, 'a'), picture(1600, 1200, 'b'), picture(1400, 1400, 'c')]}
        alt="Posted by Alice"
        onOpen={onOpen}
      />,
    );

    const buttons = screen.getAllByRole('button', { name: /^Open picture \d of 3$/ });
    expect(buttons).toHaveLength(3);
    buttons[1]?.click();
    expect(onOpen).toHaveBeenCalledWith(1);
  });
});
