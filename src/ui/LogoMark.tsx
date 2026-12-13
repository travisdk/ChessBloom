import logoUrl from '../../assets/logo/chessbloom.svg?url';

/**
 * The ChessBloom logo. Decorative: the app name next to it, or the button's aria-label, is what
 * screen readers announce, so the image is hidden from them and has no alt text.
 */
export function LogoMark({ size = 24 }: { size?: number }) {
  return <img className="logo" src={logoUrl} width={size} height={size} alt="" aria-hidden="true" draggable={false} />;
}
