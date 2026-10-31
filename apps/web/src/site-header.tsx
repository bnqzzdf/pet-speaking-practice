import type { ReactNode } from "react";
import { Icon } from "./ui";

export function SiteHeader({
  children,
  isHome = false,
}: {
  children: ReactNode;
  isHome?: boolean;
}) {
  const brand = (
    <>
      <span className="brand-mark">
        <Icon name="mic" />
      </span>
      <span>
        PET <span className="brand-name">口语练习室</span>
      </span>
    </>
  );
  return (
    <header className="site-header">
      {isHome ? (
        <div className="brand">{brand}</div>
      ) : (
        <a className="brand" href="#/" aria-label="PET 口语练习室首页">
          {brand}
        </a>
      )}
      <nav className="header-tools" aria-label="主导航">
        {children}
      </nav>
    </header>
  );
}
