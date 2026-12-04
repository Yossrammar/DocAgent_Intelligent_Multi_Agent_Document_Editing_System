import { Component, signal } from "@angular/core";
import { RouterLink, RouterLinkActive, RouterOutlet } from "@angular/router";
import { apiUrl } from "./api-origin";
import {
  LucideDynamicIcon as LucideAngularModule,
  LucideLayoutDashboard as LayoutDashboard,
  LucideFiles as Files,
  LucideFilePenLine as FilePenLine,
  LucideOrbit as Orbit,
  LucideNetwork as Network,
  LucideBot as Bot,
  LucideShieldCheck as ShieldCheck,
  LucideHistory as History,
  LucideSettings as Settings,
  LucidePanelLeftClose as PanelLeftClose,
  LucideMenu as Menu,
  LucideChevronRight as ChevronRight,
  LucideCommand as Command,
  LucideFlaskConical as FlaskConical,
} from "@lucide/angular";
@Component({
  selector: "app-root",
  standalone: true,
  imports: [RouterLink, RouterLinkActive, RouterOutlet, LucideAngularModule],
  template: ` <a class="skip-link" href="#main-content">Skip to content</a>
    <div class="shell" [class.collapsed]="collapsed()">
      <aside class="sidebar" aria-label="Main navigation">
        <a class="brand" routerLink="/dashboard"
          ><img src="logo.svg" alt="" width="38" height="38" /><span
            >DocPulse<span class="brand-ai">AI</span
            ><small>DOCUMENT INTELLIGENCE</small></span
          ></a
        >
        <div class="workspace">
          <div class="workspace-icon">
            <svg [lucideIcon]="icons.FlaskConical" [size]="18" />
          </div>
          <span>Innovation workspace<small>Nuit de l’Info · 2026</small></span
          ><span class="workspace-dot"></span>
        </div>
        <div class="nav-label">WORKSPACE</div>
        <nav>
          @for (item of navigation; track item.path) {
            <a
              [routerLink]="item.path"
              routerLinkActive="active"
              [title]="item.label"
              (click)="closeMobile()"
              ><svg [lucideIcon]="item.icon" [size]="19" /><span>{{
                item.label
              }}</span>
              @if (item.upcoming) {
                <small>SOON</small>
              }
            </a>
          }
        </nav>
        <div class="sidebar-bottom">
          <div class="phase-note">
            <span class="tiny-orb"></span><b>Building the foundation</b>
            <p>Working MVP · Human-reviewed document intelligence</p>
            <div class="phase-track"><i></i></div>
          </div>
          <div class="profile">
            <div class="avatar">DP</div>
            <span>DocPulse team<small>Hackathon workspace</small></span
            ><svg [lucideIcon]="icons.Command" [size]="16" />
          </div>
        </div>
      </aside>
      <div class="main-shell">
        <header class="topbar">
          <button
            class="icon-button"
            (click)="collapsed.set(!collapsed())"
            [attr.aria-expanded]="!collapsed()"
            aria-label="Toggle navigation"
          >
            <svg [lucideIcon]="icons.Menu" [size]="20" />
          </button>
          <div class="breadcrumb">
            Workspace <svg [lucideIcon]="icons.ChevronRight" [size]="14" />
            <b>Intelligence platform</b>
          </div>
          <div class="topbar-right">
            <span class="edition"><span></span> MVP preview</span
            ><a [href]="apiUrl('/api/docs')" target="_blank" rel="noopener"
              >API docs <span>↗</span></a
            >
            <div class="avatar small">DP</div>
          </div>
        </header>
        <main id="main-content"><router-outlet /></main>
        <footer>
          <span>DocPulse AI <i>·</i> From information to understanding.</span
          ><span
            >Made for Nuit de l’Info <span class="footer-star">✧</span></span
          >
        </footer>
      </div>
    </div>`,
})
export class AppComponent {
  apiUrl = apiUrl;
  collapsed = signal(window.innerWidth < 760);
  icons = { Menu, ChevronRight, Command, FlaskConical, PanelLeftClose };
  navigation = [
    {
      path: "/dashboard",
      label: "Dashboard",
      icon: LayoutDashboard,
      upcoming: false,
    },
    { path: "/documents", label: "Documents", icon: Files, upcoming: false },
    {
      path: "/studio",
      label: "Document Studio",
      icon: FilePenLine,
      upcoming: false,
    },
    {
      path: "/digital-twin",
      label: "Digital Twin",
      icon: Orbit,
      upcoming: false,
    },
    {
      path: "/knowledge-graph",
      label: "Knowledge Graph",
      icon: Network,
      upcoming: false,
    },
    { path: "/agents", label: "AI Agents", icon: Bot, upcoming: false },
    {
      path: "/verification",
      label: "Verification Center",
      icon: ShieldCheck,
      upcoming: false,
    },
    { path: "/history", label: "History", icon: History, upcoming: true },
    { path: "/settings", label: "Settings", icon: Settings, upcoming: true },
  ];
  closeMobile() {
    if (window.innerWidth < 760) this.collapsed.set(true);
  }
}
