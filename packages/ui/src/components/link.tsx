import { createContext, useContext, type ComponentProps, type ReactNode } from 'react';

import type { LinkDestination } from '#lib/domain';

export interface AppLinkProps extends Omit<ComponentProps<'a'>, 'href' | 'target'> {
  to: LinkDestination;
}

export type RenderLink = (props: AppLinkProps) => ReactNode;

function InertLink({ to, onClick, children, ...props }: AppLinkProps) {
  return (
    <a
      href="#"
      data-destination={to.kind}
      onClick={(event) => {
        event.preventDefault();
        onClick?.(event);
      }}
      {...props}
    >
      {children}
    </a>
  );
}

const renderInertLink: RenderLink = (props) => <InertLink {...props} />;

const LinkContext = createContext<RenderLink>(renderInertLink);

function LinkProvider({ render, children }: { render: RenderLink; children: ReactNode }) {
  return <LinkContext value={render}>{children}</LinkContext>;
}

function AppLink(props: AppLinkProps) {
  const render = useContext(LinkContext);
  return render(props);
}

export { AppLink, InertLink, LinkProvider };
