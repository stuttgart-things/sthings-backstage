import { PropsWithChildren } from 'react';
import { makeStyles } from '@material-ui/core';
import HomeIcon from '@material-ui/icons/Home';
import CategoryIcon from '@material-ui/icons/Category';
import ExtensionIcon from '@material-ui/icons/Extension';
import LibraryBooks from '@material-ui/icons/LibraryBooks';
import CreateComponentIcon from '@material-ui/icons/AddCircleOutline';
import LogoFull from './LogoFull';
import LogoIcon from './LogoIcon';
import {
  Settings as SidebarSettings,
  UserSettingsSignInAvatar,
} from '@backstage/plugin-user-settings';
import { SidebarSearchModal } from '@backstage/plugin-search';
import { VisitListener } from '@backstage/plugin-home';
import {
  Sidebar,
  sidebarConfig,
  SidebarDivider,
  SidebarGroup,
  SidebarItem,
  SidebarPage,
  SidebarScrollWrapper,
  SidebarSpace,
  useSidebarOpenState,
  Link,
} from '@backstage/core-components';
import MenuIcon from '@material-ui/icons/Menu';
import SearchIcon from '@material-ui/icons/Search';
import { MyGroupsSidebarItem } from '@backstage/plugin-org';
import GroupIcon from '@material-ui/icons/People';
import { NotificationsSidebarItem } from '@backstage/plugin-notifications';
import AnnouncementIcon from '@material-ui/icons/Announcement';
import StorefrontIcon from '@material-ui/icons/Storefront';
import { configApiRef, useApi } from '@backstage/core-plugin-api';
import { SidebarAskAi } from '../askAi';
import BuildIcon from '@material-ui/icons/Build';
import ApprovalIcon from '@material-ui/icons/AssignmentTurnedIn';
import OrdersIcon from '@material-ui/icons/ListAlt';
import { usePermission } from '@backstage/plugin-permission-react';
import { devToolsAdministerPermission } from '@backstage/plugin-devtools-common';
import { usePlatformUser } from '../../scaffolder/machineryOrder/usePlatformUser';

const useSidebarLogoStyles = makeStyles({
  root: {
    width: sidebarConfig.drawerWidthClosed,
    height: 3 * sidebarConfig.logoHeight,
    display: 'flex',
    flexFlow: 'row nowrap',
    alignItems: 'center',
    marginBottom: -14,
  },
  link: {
    width: sidebarConfig.drawerWidthClosed,
    marginLeft: 24,
  },
});

const SidebarLogo = () => {
  const classes = useSidebarLogoStyles();
  const { isOpen } = useSidebarOpenState();

  return (
    <div className={classes.root}>
      <Link to="/" underline="none" className={classes.link} aria-label="Home">
        {isOpen ? <LogoFull /> : <LogoIcon />}
      </Link>
    </div>
  );
};

// RAG-AI assistant (sidebar entry and ctrl+,), only where the backend has
// the rag-ai plugin loaded (ragAi.enabled / RAG_AI_ENABLED). Own modal on
// Roadie's RagAiApi, with chips from ragAi.pinnedQuestions (../askAi).
const RagAiSidebarItem = () => {
  const config = useApi(configApiRef);
  return config.getOptionalBoolean('ragAi.enabled') ? (
    <SidebarAskAi title="Ask AI" />
  ) : null;
};

// Platform-only admin page (/devtools). Hidden unless the permission policy
// grants devtools.administer, i.e. for platform-team.
/**
 * Approvals (#331), where ordering through the order service is set up,
 * and only for platform users (#332: platformGroups, fed by the ZITADEL
 * roles). Who may approve what stays the order service's answer.
 */
const ApprovalsSidebarItem = () => {
  const config = useApi(configApiRef);
  const platform = usePlatformUser();
  if (!config.getOptionalString('machineryOrder.zitadelProjectId')) {
    return null;
  }
  if (!platform) return null;
  return <SidebarItem icon={ApprovalIcon} to="approvals" text="Approvals" />;
};

/** My orders (machinery-order-service#117), next to Approvals. */
const OrdersSidebarItem = () => {
  const config = useApi(configApiRef);
  if (!config.getOptionalString('machineryOrder.zitadelProjectId')) {
    return null;
  }
  return <SidebarItem icon={OrdersIcon} to="orders" text="My orders" />;
};

const DevToolsSidebarItem = () => {
  const { allowed } = usePermission({
    permission: devToolsAdministerPermission,
  });
  return allowed ? (
    <SidebarItem icon={BuildIcon} to="devtools" text="DevTools" />
  ) : null;
};

export const Root = ({ children }: PropsWithChildren<{}>) => (
  <SidebarPage>
    <Sidebar>
      <SidebarLogo />
      <SidebarGroup label="Search" icon={<SearchIcon />} to="/search">
        <SidebarSearchModal />
      </SidebarGroup>
      <RagAiSidebarItem />
      <SidebarDivider />
      <SidebarGroup label="Menu" icon={<MenuIcon />}>
        {/* Global nav, not org-specific */}
        <SidebarItem icon={HomeIcon} to="/" text="Home" />
        <SidebarItem icon={StorefrontIcon} to="offerings" text="Offerings" />
        <SidebarItem icon={CategoryIcon} to="catalog" text="Catalog" />
        <MyGroupsSidebarItem
          singularTitle="My Group"
          pluralTitle="My Groups"
          icon={GroupIcon}
        />
        <SidebarItem icon={ExtensionIcon} to="api-docs" text="APIs" />
        <SidebarItem icon={LibraryBooks} to="docs" text="Docs" />
        <SidebarItem icon={CreateComponentIcon} to="create" text="Create..." />
        <OrdersSidebarItem />
        <ApprovalsSidebarItem />
        <SidebarItem
          icon={AnnouncementIcon}
          to="announcements"
          text="Announcements"
        />
        {/* End global nav */}
        <SidebarDivider />
        <SidebarScrollWrapper>
          {/* Items in this group will be scrollable if they run out of space */}
        </SidebarScrollWrapper>
      </SidebarGroup>
      <SidebarSpace />
      <SidebarDivider />
      <NotificationsSidebarItem />
      <DevToolsSidebarItem />
      <SidebarDivider />
      <SidebarGroup
        label="Settings"
        icon={<UserSettingsSignInAvatar />}
        to="/settings"
      >
        <SidebarSettings />
      </SidebarGroup>
    </Sidebar>
    {/* Records page visits for Recently/Top Visited on the home page. */}
    <VisitListener />
    {children}
  </SidebarPage>
);
