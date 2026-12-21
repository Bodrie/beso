import { render, screen } from '@testing-library/react';
import { PostImages } from './post-images';

const picture = (width: number | null, height: number | null, name = 'a') => ({
  url: `http://localhost:3000/api/v1/uploads/post/${name}.webp`,
  width,
  height,
});

describe('PostImages', () => {
  it('shows a single portrait whole: its frame narrows to keep the height limit', () => {
    render(<PostImages images={[picture(1200, 1600)]} alt="Posted by Alice" />);

    const img = screen.getByRole('img', { name: 'Posted by Alice' });
    // The frame takes the picture's proportions, as wide as the card allows under 32rem
    // (3:4 → 24rem; jsdom stores the calc() worked out).
    expect(img.parentElement?.parentElement?.style.width).toBe('min(100%, 24rem)');
    // Sized by its own proportions inside it, never cut to a box of another shape.
    expect(img).toHaveAttribute('width', '1200');
    expect(img).toHaveAttribute('height', '1600');
    expect(img).not.toHaveClass('object-cover');
  });

  it('takes the height limit it is given (the post page, an embed)', () => {
    render(<PostImages images={[picture(1600, 900)]} alt="Posted by Alice" maxHeight="16rem" />);

    const img = screen.getByRole('img', { name: 'Posted by Alice' });
    expect(img.parentElement?.parentElement?.style.width).toBe('min(100%, 28.4448rem)');
  });

  it('lets a picture without a stored size find its own width under the limit', () => {
    render(<PostImages images={[picture(null, null)]} alt="Posted by Alice" />);

    const img = screen.getByRole('img', { name: 'Posted by Alice' });
    expect(img.style.maxHeight).toBe('32rem');
    expect(img.parentElement?.parentElement?.style.width).toBe('');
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
