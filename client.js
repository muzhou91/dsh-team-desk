/**
 * Browser half of team-desk: an interactive team board.
 *
 * The page is a global panel (`main` key `team-desk`) opened from
 * `sidebar.panellist`, not a Session view: a team belongs to the profile, so a
 * person can run the whole project loop without opening a chat — create a team,
 * invite another account, start a member, hand out work, read what members
 * report, answer their questions, dispatch, and dismiss.
 *
 * Two Host endpoints over the ordinary Connection RPC carrier, `/api`:
 *   `teamDesk/board` → `{ ok, value }`   one snapshot, polled every 3s
 *   `teamDesk/act`   → `{ ok, value }`   one mutation, args are positional
 * Every rule stays on the Host: the page only sends intent (`{ op, ... }`), and
 * a member's own DSH forwards the member-safe subset to its hub.
 *
 * This file is a client bundle, not a module graph entry: it registers its
 * factory with the shell's module loader and resolves React through `require`,
 * exactly like the shipped client bundles.
 */

window.__ModuleLoader__.load({
  id: `dsh-team-desk`,
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: `Module` })

    const react = require(`react`)
    const h = react.createElement

    const NS = `teamDesk`
    const PANEL_ID = `team-desk`
    const ROLES = [`lead`, `pm`, `dev`, `tester`]
    // The kinds a subproject can be. The kind picks the lane its cards default
    // to, so the page never asks for both.
    const GROUP_KINDS = [`clarify`, `frontend`, `backend`, `test`, `other`]
    // `proposed` sits between "nobody holds it" and "someone is working on it":
    // the order is out, and the member has not yet said whether it will take it.
    // `rejected` was listed here and in the Host's lifecycle, but no code ever
    // wrote it: the status filter offered a state that could never match. The
    // Host's own comment already dropped it; the page follows.
    const STATUSES = [`open`, `proposed`, `claimed`, `review`, `verified`, `done`]
    const STATUS_RANK = { open: 0, proposed: 1, claimed: 2, review: 3, verified: 4, done: 5 }
    // One page, a fixed set of views. `scope` marks the ones that draw a single
    // project; the rest either aggregate or narrow by the rail.
    const VIEWS = [
      { id: `overview`, label: `viewOverview`, scope: false },
      { id: `tasks`, label: `viewTasks`, scope: false },
      { id: `timeline`, label: `viewTimeline`, scope: true },
      { id: `people`, label: `viewPeople`, scope: false },
      { id: `inbox`, label: `viewInbox`, scope: false },
    ]

    const en = {
      panel: `Workspace`,
      title: `Team board`,
      refresh: `Refresh`,
      updated: `updated {time}`,
      autoRefresh: `refreshes every 3s`,
      unavailable: `Cannot read the board: {reason}`,
      staleBoard: `This board may be stale: the last read failed ({reason}). It shows the last board that loaded and refreshes on its own once the connection is back.`,
      retry: `Retry`,
      cancel: `Cancel`,
      confirmDismiss: `Remove {name} from the team? Their tasks are released.`,
      confirmLeave: `Leave this team? The tasks you hold are released.`,
      downloadFailed: `Could not read the body of {path}; try again.`,
      host: `Dispatch host`,
      port: `port {port}`,
      listen: `listen {listen}`,
      interval: `dispatch every {seconds}s`,
      manual: `manual dispatch only`,
      hubOff: `not listening (local mode)`,
      memberNote: `This DSH is a network member; reads and writes go through the host hub.`,

      members: `Member processes`,
      memberCount: `{count} members`,
      noMembers: `No members yet. Invite another DSH, or start one right here.`,
      roleLead: `Lead`,
      rolePm: `PM`,
      roleDev: `Dev`,
      roleTester: `Tester`,
      originStaffed: `staffed`,
      originJoined: `joined`,
      originRemote: `remote`,
      statusWorking: `running`,
      statusIdle: `idle`,
      statusOffline: `offline`,
      agent: `agent {status}`,
      inbox: `inbox {count}`,
      session: `session {id}`,
      seen: `heartbeat {age} ago`,
      noTask: `no task`,
      revision: `r{revision}`,
      blocked: `waits on {count}`,
      owner: `owner {owner}`,
      unowned: `unowned`,
      today: `just now`,
      seconds: `{n}s`,
      minutes: `{n}m`,
      hours: `{n}h`,
      days: `{n}d`,

      tasks: `Tasks`,
      progress: `Progress`,
      consoleLabel: `Team console`,
      metricDone: `Accepted`,
      metricDoneSub: `{done}/{total} accepted`,
      metricReview: `Awaiting sign-off`,
      metricReviewSub: `{review} awaiting verification · {verified} with the Lead`,
      metricBlocked: `Blocked`,
      metricBlockedSub: `unfinished dependency`,
      metricMembers: `Members`,
      metricMembersSub: `{online} online`,
      noTasksYet: `No tasks yet. Add one, or let the PM break the requirement down first.`,
      progressLine: `{done}/{total} done · {verified} awaiting the Lead · {review} awaiting verification · {claimed} in progress · {proposed} awaiting intake · {open} open`,
      progressBlocked: `{count} blocked`,
      progressUnassigned: `{count} unassigned`,
      gantt: `Timeline`,
      ganttRange: `{from} → {to}`,
      ganttEmpty: `No task carries a timestamp yet.`,
      ganttNow: `now`,
      ganttDeps: `waits on {list}`,
      ganttDurM: `{n}m`,
      ganttDurH: `{n}h`,
      ganttDurD: `{n}d`,
      load: `{count} held`,
      colReview: `Awaiting verification`,
      colRejected: `Rejected`,
      accept: `Accept`,
      acceptNote: `Acceptance note (optional)`,
      verify: `Pass verification`,
      verifyNote: `Verification note (the command you ran)`,
      take: `Take it`,
      counter: `Send back`,
      counterNote: `What has to change: scope, acceptance check, or split it`,
      decline: `Decline`,
      declineNote: `Why you cannot take it (the Lead reads this)`,
      proposal: `{who} sent it back: {text}`,
      proposalScope: `Asked for scope: {list}`,
      proposalAcceptance: `Asked for acceptance: {text}`,
      adoptProposal: `Take the proposal`,
      intakeConfirmed: `No scope or acceptance check on this brief — a person confirmed taking it`,
      statusOpen: `open`,
      statusProposed: `awaiting intake`,
      statusClaimed: `in progress`,
      statusReview: `awaiting verification`,
      statusVerified: `awaiting the Lead`,
      statusDone: `accepted`,
      lane: `lane {lane}`,
      thread: `Task messages`,
      threadEmpty: `Nothing has been said about this task yet.`,
      discuss: `Discuss`,
      noVerify: `waiting for verification`,
      verifyNoteShort: `Verify: {text}`,
      archiveFailed: `Delivery artifact not archived: {reason}. Free the project's document quota, then reopen the task and accept it again to retry.`,
      threadMore: `Show all {count} messages`,
      threadLess: `Collapse the thread`,
      laneRoutes: `routed by lane`,
      ownerPick: `Send to`,
      taskMessagePlaceholder: `Say something about this task…`,
      none: `empty`,
      addTask: `Add task`,
      taskTitle: `Title`,
      taskAcceptance: `Acceptance`,
      taskScope: `Scope (comma separated)`,
      taskOwner: `Assign to`,
      add: `Add`,
      cancel: `Cancel`,
      assignTo: `Reassign`,
      complete: `Complete`,
      reopen: `Send back`,
      release: `Release`,
      note: `Note / evidence`,
      dispatchNow: `Dispatch now`,
      dispatchResult: `queued {queued}, delivered {delivered}`,
      acceptance: `acceptance: {text}`,
      noAcceptance: `no acceptance recorded`,
      scopeLabel: `Write scope`,

      invites: `Invitations`,
      invite: `Invite`,
      inviteName: `Member name`,
      inviteNote: `First instruction, delivered on join`,
      inviteHint: `Send this block to the person on the other DSH: install dsh-team-desk, open the Workspace panel, choose "Join a team", and paste the hub and code.`,
      copy: `Copy`,
      copied: `Copied`,
      noInvites: `No invitation is waiting to be redeemed.`,
      pendingInvites: `{count} unredeemed invites`,
      outbox: `{count} queued deliveries`,
      expiresNote: `A code works once and expires after seven days.`,

      asks: `Decisions`,
      noAsks: `Nothing is waiting on a decision.`,
      answerPlaceholder: `Answer…`,
      answer: `Answer`,
      intakeConfirm: `Confirm before work starts`,
      approveClaim: `Approve claim`,
      rejectBrief: `Reject & return`,
      confirmPending: `Awaiting human confirmation`,
      confirmApproved: `Approved by {by}`,
      confirmRejected: `Rejected by a person`,
      confirmExpired: `Confirmation expired — returned to open`,

      notices: `Reports to the owner`,
      activity: `Recent activity`,
      eventInvite: `invited`,
      eventJoin: `joined`,
      eventLeave: `left`,
      eventDismiss: `removed`,
      eventRevive: `revived`,
      kindQuestion: `Decision`,
      kindAnswer: `Answered`,
      kindNotice: `Update`,
      noNotices: `Nothing has been sent to the owner yet.`,
      clearNotice: `Dismiss`,

      createTeam: `New team`,
      deleteTeam: `Delete team`,
      confirmDeleteTeam: `Only a team with no tasks can be deleted, and it cannot be undone. Sure?`,
      teamGoal: `Goal (optional, one or two sentences)`,
      teamName: `Team name (required)`,
      teamNameNeeded: `A team needs a name.`,
      ownerName: `Your name (the board owner)`,
      create: `Create`,
      joinTeam: `Join a team`,
      joinHint: `On the other DSH install the same plugin, then paste the invitation block from the host panel here.`,
      hubUrl: `Hub URL`,
      inviteCode: `Invite code`,
      memberName: `Member name`,
      role: `Role`,
      join: `Join`,
      leave: `Leave team`,
      leaveConfirm: `Leaving releases the tasks you hold; the host deletes your seat.`,
      startMember: `Start a member`,
      start: `Start`,
      message: `Message`,
      ask: `Ask`,
      dismiss: `Remove`,
      send: `Send`,
      messagePlaceholder: `Say something to {name}…`,
      questionPlaceholder: `What should {name} decide…`,
      working: `working…`,
      empty: `No team exists in this profile yet. Create one below, or join someone else's.`,
      failed: `Action failed: {reason}`,
      sent: `sent`,
      memberMode: `I am {name} · {role}`,
      mine: `My tasks`,
      noMine: `Nothing is on my plate.`,
      claim: `Claim`,
      activeTeam: `Team`,

      tcSearch: `Search title, acceptance, owner…`,
      tcClear: `Clear filters`,
      tcTasks: `All tasks`,
      tcCount: `{shown}/{total} tasks`,
      tcEmpty: `No task matches these filters.`,
      tcBlockedOnly: `Blocked only`,
      tcBlockedHint: `Only cards still waiting on a dependency`,
      attentionBlocked: `Blocked by a dependency`,
      attentionBlocks: `waiting on {count} dependencies`,
      attentionOverdue: `Overdue`,
      riskTitle: `Blocked and at risk`,
      riskWait: `waiting on {count}`,
      riskBlocks: `blocking {count} downstream`,
      riskStuck: `stuck for {age}`,
      alreadyLate: `Late`,
      alreadyBlocked: `Blocked`,
      priorityLow: `Low`,
      priorityNormal: `Normal`,
      priorityHigh: `High`,
      priorityUrgent: `Urgent`,
      dueOn: `due {date}`,
      overdueBy: `overdue by {age}`,
      effort: `est {estimate} · logged {worked}`,
      withdrawnBadge: `withdrawn`,
      withdrawTask: `Withdraw`,
      restoreTask: `Restore`,
      logEffort: `Log effort`,
      logMinutesHint: `minutes, e.g. 45`,
      withdrawReason: `Reason for withdrawing (optional)`,
      attentionBlocksDown: `waiting on {count} · blocking {downstream} downstream`,
      tcNoTasks: `No task exists in this profile yet.`,
      tcSort: `Sort`,
      tcSortUpdated: `Recently updated`,
      tcSortCreated: `Newest first`,
      tcSortStatus: `By state`,
      tcAllTeams: `All teams`,
      tcAllStatus: `Any status`,
      tcAllLanes: `Any lane`,
      tcAllOwners: `Anyone`,
      tcUnownedOnly: `Unowned only`,
      tcLane: `Lane`,
      tcOwner: `Owner`,
      tcStatus: `State`,
      tcOpenRow: `Open the task`,
      tcCloseRow: `Close the task`,

      workLabel: `Workspace`,
      workAll: `All teams`,
      followTitle: `Project follow-up`,
      followSub: `{projects} projects · {tasks} cards · across {teams} teams`,
      filterAll: `All`,
      filterActive: `In progress`,
      filterGate: `Awaiting review`,
      filterDone: `Completed`,
      searchProjects: `Search projects by name or goal`,
      moreActions: `More`,
      stateActive: `In progress`,
      stateGate: `Awaiting review`,
      stateDone: `Completed`,
      stateEmpty: `Not started`,
      cardSub: `{groups} groups · {tasks} cards`,
      followEmpty: `Nothing to follow up on yet`,
      followEmptyHint: `Create a project to start following work, or join a team.`,
      followAllHint: `Whole workspace · all teams`,
      closeDetail: `Close details`,
      backToList: `← Back to the list`,
      detailNoGoal: `No goal written yet`,
      resizeDetail: `Drag to resize the detail (double-click to reset)`,
      detailTeam: `Team`,
      pickProject: `Pick a project to see its tasks and people`,
      workNew: `New team`,
      workJoin: `Join a team`,
      viewOverview: `Overview`,
      viewTasks: `Tasks`,
      viewTimeline: `Timeline`,
      viewPeople: `People`,
      viewInbox: `Inbox`,
      projectTasks: `{done}/{total} cards`,
      groupUngrouped: `Not in a group`,
      groupWaiting: `waiting on {list}`,
      groupParallel: `can run in parallel`,
      kindClarify: `Clarification`,
      kindFrontend: `Front end`,
      kindBackend: `Back end`,
      kindTest: `Tests`,
      kindOther: `Other`,
      projectSub: `{groups} groups · {tasks} cards`,
      newProject: `New project`,
      newProjectHint: `A project is one requirement. Groups split it, and groups hold the cards.`,
      projectName: `Project name (e.g. Login 1.0)`,
      projectGoal: `What this requirement has to achieve`,
      projectBlank: `No project in this team yet. Break a requirement down first.`,
      docsTitle: `Documents`,
      docsEmpty: `No documents in this project yet.`,
      artifactsTitle: `Documents`,
      templateUse: `Start from`,
      subtaskOf: `Subtask of {title}`,
      subtaskProgress: `{done}/{total} subtasks done`,
      attachAdd: `Attach`,
      attachLabel: `What it is`,
      attachUrl: `https:// link`,
      docDraft: `draft`,
      docPublish: `Publish`,
      docVersions: `Versions {count}`,
      docHistoryTitle: `Earlier versions`,
      docRestore: `Restore this version`,
      artifactOpenTask: `Open the task`,
      artifactsOpen: `Open`,
      artifactsDownload: `Download`,
      artifactTask: `Task output`,
      artifactUser: `User documents`,
      artifactProgram: `Program output`,
      artifactLoading: `Loading…`,
      artifactLoadFailed: `Could not load the document.`,
      closeArtifact: `Close document`,
      newGroup: `Add group`,
      groupName: `Group name (blank uses the kind)`,
      groupGoal: `What this group hands over`,
      groupDeps: `Wait for these groups first`,
      groupNoDeps: `Waits on nothing — runs in parallel`,
      groupKind: `Group kind`,
      needTeam: `This view draws one team. Pick one on the left.`,
      kpiTeams: `Teams`,
      kpiTeamsSub: `{members} members · {online} online`,
      kpiTasks: `Tasks`,
      kpiTasksSub: `{open} open · {claimed} in progress`,
      kpiGate: `Awaiting sign-off`,
      kpiGateSub: `{review} awaiting verification · {verified} with the Lead`,
      teamScore: `{done}/{total} accepted`,
      attention: `Needs you`,
      attentionNone: `Nothing is waiting on your decision.`,
      attentionCount: `{count} items`,
      attentionAccept: `Final sign-off`,
      attentionVerify: `Verification`,
      attentionAsk: `Answer needed`,
      attentionOffline: `Owner offline`,
      attentionStale: `idle {age}`,
      attentionMore: `Show {count} more`,
      attentionLess: `Collapse`,
      openTask: `Open`,
      teamsProgress: `Projects`,
      teamOnline: `{online}/{total} online`,
      recent: `Recently updated`,
      recentNone: `No task yet.`,
      myWork: `My tasks`,
      myWorkEmpty: `Nothing is on my plate.`,
      decisions: `Waiting on me`,
      noDecisions: `Nothing is waiting on an answer.`,
      crew: `Members`,
      seat: `Seat`,
      colAcceptance: `Acceptance`,
      colUpdated: `Updated`,
      close: `Close`,
      startTitle: `Create a team, or join one`,
      startBody: `A team is a delivery project and an account resource group. Members are invited in their own DSH; tasks reach them by lane.`,
    }

    const css = `
/* A calm workspace in the language of the team proposal board: paper-white
   cards on a soft gray canvas, one blue accent used sparingly, and a type
   scale that follows the panel width so it reads docked or maximised. */
.td-page{
  /* Native automation-task language: alias tokens first, the old light palette
     stays as a fallback so the preview (outside the harness) still renders. */
  --td-fs:14px;
  --td-canvas:var(--dsw-alias-bg-base,#f7f8fa);
  --td-bg:var(--dsw-alias-bg-body,#fff);--td-panel:var(--dsw-alias-bg-body,#fff);
  --td-panel2:var(--dsw-alias-bg-soft,#f7f9fc);--td-panel3:var(--dsw-alias-bg-fill,#eef1f7);
  --td-line:var(--dsw-alias-border-l1,#e3e8f0);--td-line-2:var(--dsw-alias-border-l2,#ccd5e3);
  --td-fg:var(--dsw-alias-label-primary,#1f2937);--td-muted:var(--dsw-alias-label-secondary,#5b667a);--td-dim:var(--dsw-alias-label-tertiary,#8791a3);
  --td-blue:var(--dsw-alias-state-business-primary,#2563eb);--td-teal:#0f9d6e;--td-mint:#0f9d6e;--td-purple:#7c3aed;
  --td-ok:var(--dsw-alias-state-success-primary,#0f9d6e);--td-warn:var(--dsw-alias-state-warn-primary,#b45309);--td-bad:var(--dsw-alias-state-error-primary,#dc2626);
  --td-accent:var(--dsw-alias-state-business-primary,#2563eb);--td-accent-soft:var(--dsw-alias-interactive-bg-hover,#eef4ff);--td-tint:var(--dsw-alias-interactive-bg-hover,#f1f6ff);
  --td-shadow:0 1px 2px rgba(16,24,40,.04),0 4px 14px rgba(16,24,40,.04);
  --td-mono:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,monospace);
  display:flex;flex-direction:column;box-sizing:border-box;height:100%;min-height:0;overflow:auto;scrollbar-gutter:stable;
  padding:0 clamp(24px,4vw,48px) 48px;background:var(--td-canvas);
  font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC',sans-serif);font-size:var(--td-fs);line-height:1.6;color:var(--td-fg);
  -webkit-font-smoothing:antialiased;
}
/* The native Plugins and automation-task pages share a 960px centered column
   with the same responsive inline insets — keep the workspace on that grid. */
.td-wrap{width:100%;max-width:960px;margin:0 auto;display:flex;flex-direction:column;gap:1.1em}
@media (max-width:767px){.td-page{padding-inline:20px}}

/* Project follow-up: the native automation-task page shape. A heading with a
   split create action, a pill filter row, a search field, then a list of cards
   whose leading tile carries the read-only progress. */
.td-follow-head{flex-wrap:wrap;justify-content:space-between;align-items:center;gap:16px;margin-bottom:4px;padding-top:28px;display:flex}
[data-platform=darwin] .td-follow-head{padding-top:calc(28px + var(--dsh-frame-top-clearance,0px))}
.td-follow-head h1{flex:0 auto;min-width:0;max-width:100%;margin:0;font-size:20px;font-weight:500;line-height:28px}
.td-follow-sub{margin:0;color:var(--td-dim);font-size:13px;line-height:20px}
.td-follow-actions{white-space:nowrap;flex:none;align-items:center;gap:8px;display:flex}
.td-follow-filters{flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:14px;display:flex}
.td-follow-filter{height:28px;color:var(--td-dim);font:inherit;white-space:nowrap;cursor:pointer;background:transparent;border:0;border-radius:14px;
  -webkit-appearance:none;appearance:none;flex:none;align-items:center;padding:0 12px;font-size:13px;line-height:22px;
  display:inline-flex;transition:background .12s,color .12s}
@media (hover:hover){.td-follow-filter:hover{color:var(--td-fg)}}
.td-follow-filter--on,.td-follow-filter--on:hover{background:transparent;color:var(--td-accent);font-weight:600}
.td-searchrow{align-items:center;gap:8px;margin-bottom:16px;display:flex}
.td-search{box-sizing:border-box;min-width:0;height:36px;flex:1;border:1px solid var(--td-line-2);border-radius:12px;color:var(--td-fg);
  font:inherit;font-size:13px;line-height:20px;padding:0 12px;background:var(--td-bg);outline:none;transition:border-color .12s}
.td-search::placeholder{color:var(--td-dim)}
.td-search:focus{border-color:var(--td-accent)}
.td-projlist{display:flex;flex-direction:column;gap:8px}
.td-projcard{--card-fill:var(--td-bg);--card-hover:var(--td-panel2);box-sizing:border-box;border:1px solid var(--td-line);border-radius:var(--dsw-radius-lg,12px);
  background:var(--card-fill);color:var(--td-fg);gap:10px;padding:10px 12px;transition:background-color .12s;position:relative;overflow:hidden}
@media (hover:hover){.td-projcard:hover{background:var(--card-hover)}}
.td-projcard-open{z-index:1;border-radius:inherit;cursor:pointer;background:none;border:0;width:100%;padding:0;position:absolute;inset:0;
  font-size:0;color:transparent;overflow:hidden;text-indent:-9999px}
.td-projcard-open:focus-visible{box-shadow:inset 0 0 0 2px var(--td-accent);outline:none}
.td-projcard-row{z-index:2;pointer-events:none;align-items:center;gap:10px;min-width:0;min-height:44px;display:flex;position:relative}
.td-projlead{box-sizing:border-box;border:1px solid var(--td-line);background:var(--td-panel3);width:40px;height:40px;color:var(--td-muted);
  border-radius:10px;flex:none;place-items:center;display:grid;font:700 12px/1 var(--td-mono);font-variant-numeric:tabular-nums}
.td-projbody{flex-direction:column;flex:auto;gap:2px;min-width:0;display:flex}
.td-projtitle{text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:500;line-height:20px;overflow:hidden}
.td-projgoal{text-overflow:ellipsis;white-space:nowrap;color:var(--td-dim);font-size:12px;line-height:18px;overflow:hidden}
.td-projmeta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;color:var(--td-dim);font-size:11px;line-height:16px}
.td-projmeta b{font-weight:600;color:var(--td-muted)}
.td-projstatus{font-size:12px;line-height:20px;white-space:nowrap;flex:none;color:var(--td-muted)}
.td-projstatus--active{color:var(--td-accent)}.td-projstatus--gate{color:var(--td-purple)}.td-projstatus--done{color:var(--td-ok)}
.td-projstatus--empty{color:var(--td-dim)}
.td-projbar{height:3px;border-radius:3px;background:var(--td-panel3);overflow:hidden;margin-top:2px}
.td-projbar > i{display:block;height:100%;border-radius:3px;background:var(--td-accent)}
/* Teams are sections with their projects nested underneath: a tinted team
   header card, then an indented list that belongs to it. */
.td-follow-groups{display:flex;flex-direction:column;gap:20px}
.td-team-section{display:flex;flex-direction:column;gap:12px}
.td-teamcard{--card-fill:var(--td-panel2);--card-hover:var(--td-tint);box-sizing:border-box;border:1px solid var(--td-line);border-radius:var(--dsw-radius-lg,12px);
  background:var(--card-fill);color:var(--td-fg);padding:10px 12px;position:relative;overflow:hidden}
@media (hover:hover){.td-teamcard:hover{background:var(--card-hover)}}
.td-teamcard--on{border-color:#cfe0fb;background:var(--td-tint);box-shadow:inset 3px 0 0 var(--td-accent)}
.td-teamcard-open{position:absolute;inset:0;width:100%;border:0;background:none;font-size:0;color:transparent;text-indent:-9999px;overflow:hidden;z-index:1;cursor:pointer}
.td-teamcard-open:focus-visible{box-shadow:inset 0 0 0 2px var(--td-accent);outline:none}
.td-teamcard-row{position:relative;z-index:2;pointer-events:none;display:flex;align-items:center;gap:10px;min-height:40px}
.td-team-mark{width:8px;height:8px;border-radius:2px;background:var(--td-accent);flex:none;margin:0 5px}
.td-teamcard-body{display:flex;flex-direction:column;gap:2px;min-width:0;flex:auto}
.td-teamcard-name{font-size:14px;font-weight:600;line-height:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-teamcard-goal{color:var(--td-dim);font-size:12px;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-teamcard-count{flex:none;font:600 12px/1 var(--td-mono);color:var(--td-muted);background:var(--td-bg);border:1px solid var(--td-line);border-radius:14px;padding:5px 10px}
.td-team-projects{display:flex;flex-direction:column;gap:8px;margin-left:20px;padding-left:14px;border-left:2px solid var(--td-line)}
.td-follow-empty{text-align:center;color:var(--td-dim);flex-direction:column;align-items:center;padding:48px 20px;font-size:14px;display:flex}
.td-follow-empty h2{font-size:14px;font-weight:400;line-height:1.6;margin:0 0 8px;color:var(--td-dim)}
.td-follow-empty svg{color:var(--td-line-2);margin-bottom:12px}
.td-follow-more-wrap{position:relative;display:inline-flex}
.td-follow-more{position:absolute;top:calc(100% + 4px);right:0;z-index:5;min-width:9em;flex-direction:column;gap:2px;
  border:1px solid var(--td-line);border-radius:10px;background:var(--td-bg);box-shadow:var(--td-shadow);padding:4px}
.td-follow-more button{border:0;background:none;color:var(--td-fg);font:inherit;font-size:13px;text-align:left;cursor:pointer;border-radius:6px;padding:7px 10px;white-space:nowrap}
@media (hover:hover){.td-follow-more button:hover{background:var(--td-panel2)}}

/* Master-detail, the way the native automation-task page reads: the project
   list is the constant left pane and the selected project opens beside it.
   No second navigation axis — team is a tag on the row and one tab in the
   detail, not a rail that reorganises the whole page.

   The detail is its own card, set off the list by a gap, so opening a row
   narrows the list evenly instead of slicing a column off it. Its width is a
   preference the reader drags, remembered per profile. */
/* The workspace fills the page; the two panes scroll on their own so opening
   or reading a detail never drags the team list with it. No page-level scroll
   means no reserved scrollbar gutter on the right edge either. */
.td-page--workspace{overflow:hidden;scrollbar-gutter:auto;padding-bottom:0}
.td-page--workspace .td-workspace{flex:1 1 auto;min-height:0;overflow:hidden}
/* Both panes, and every box inside them, stay scrollable but show no bar. */
.td-page--workspace *{scrollbar-width:none}
.td-page--workspace *::-webkit-scrollbar{display:none;width:0;height:0}
.td-workspace{display:flex;align-items:stretch;gap:0;width:100%;min-height:0}
.td-listpane{flex:1 1 auto;min-width:0;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding-bottom:48px}
.td-workspace--detail{gap:clamp(14px,1.8vw,22px);--td-detail-w:46%}
.td-workspace--detail .td-listpane{flex:1 1 auto;min-width:0}
.td-detail{position:relative;flex:0 0 var(--td-detail-w,46%);width:var(--td-detail-w,46%);min-width:0;min-height:0;
  display:flex;flex-direction:column;background:var(--td-panel);border:0;box-shadow:none;
  border-radius:var(--dsw-radius-lg,12px)}
.td-detail-scroll{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:1em;overflow-y:auto;overscroll-behavior:contain;padding:0 1.35em 1.35em}
.td-detail-resize{position:absolute;left:-11px;top:0;bottom:0;width:14px;padding:0;border:0;background:transparent;
  cursor:col-resize;touch-action:none;-webkit-appearance:none;appearance:none}
.td-detail-resize::after{content:"";position:absolute;left:5px;top:calc(50% - 28px);width:3px;height:56px;
  border-radius:3px;background:var(--td-line-2);transition:background .12s}
@media (hover:hover){.td-detail-resize:hover::after{background:var(--td-muted)}}
.td-detail-resize:focus-visible{outline:none}
.td-detail-resize:focus-visible::after{background:var(--td-accent)}
.td-detail-head{position:relative;display:flex;flex-direction:column;gap:.2em;padding-top:28px}
.td-detail-back{display:none;align-self:flex-start;margin:0 0 .2em;border:0;background:none;padding:0;color:var(--td-accent);font:inherit;font-size:.86em;cursor:pointer}
.td-detail-back:hover{text-decoration:underline}
[data-platform=darwin] .td-detail-head{padding-top:calc(28px + var(--dsh-frame-top-clearance,0px))}
.td-detail-close{position:absolute;top:28px;right:0;width:28px;height:28px;display:grid;place-items:center;border:1px solid var(--td-line);
  border-radius:8px;background:var(--td-bg);color:var(--td-dim);font:inherit;font-size:16px;line-height:1;cursor:pointer}
[data-platform=darwin] .td-detail-close{top:calc(28px + var(--dsh-frame-top-clearance,0px))}
@media (hover:hover){.td-detail-close:hover{background:var(--td-panel2);color:var(--td-fg)}}
.td-detail-title{margin:0;font-size:20px;font-weight:500;line-height:28px}
.td-detail-goal{margin:0;color:var(--td-dim);font-size:13px;line-height:20px}
.td-detail-tags{display:flex;flex-wrap:wrap;gap:8px;margin-top:.3em}
.td-team-danger{margin-top:.45em}
.td-tag{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--td-line);border-radius:14px;padding:2px 10px;
  background:var(--td-panel2);color:var(--td-muted);font-size:12px;line-height:18px}
.td-tag b{font-weight:600;color:var(--td-fg)}
.td-detail .td-views{margin-top:.1em}
/* Every view drops its sections straight in here. One gap rule keeps the
   spacing identical across overview, tasks, timeline, people and inbox, and
   any section added later inherits it without its own margin. */
.td-detail-body{display:flex;flex-direction:column;gap:1.4em;min-width:0}
.td-detail-empty{display:flex;align-items:center;justify-content:center;min-height:16em;color:var(--td-dim);font-size:14px;text-align:center;padding:2em}
.td-projcard--on{background:var(--td-tint);border-color:#cfe0fb;box-shadow:inset 3px 0 0 var(--td-accent)}
.td-page *{box-sizing:border-box}
@media (max-width:900px){
  .td-workspace--detail{display:block}
  .td-workspace--detail .td-listpane{display:none}
  .td-detail{flex-basis:auto;width:auto;height:100%;border:0;padding:0}
  .td-detail-scroll{padding-left:1.1em;padding-right:1.1em}
  .td-detail-resize{display:none}
  .td-detail-back{display:inline-block}
}
.td-page::-webkit-scrollbar{width:.7em;height:.7em}
.td-page::-webkit-scrollbar-thumb{background:#d9dfe9;border-radius:1em;border:2px solid #fff}
.td-page::-webkit-scrollbar-thumb:hover{background:#c3cbd9}
/* low-value meta stays in the DOM (and in assistive text) but off the page */
.td-page .td-soft{display:none}

/* Header: one compact band, the way a topbar carries a brand and a status. */
.td-head{display:flex;align-items:flex-start;justify-content:space-between;gap:1em;flex-wrap:wrap;
  border:1px solid var(--td-line);border-radius:.85em;padding:1em 1.25em;
  background:var(--td-panel);box-shadow:var(--td-shadow)}
.td-eyebrow{font-size:.74em;letter-spacing:.16em;text-transform:uppercase;color:var(--td-dim);font-weight:700;margin-bottom:.3em}
.td-title{margin:0;font-size:1.45em;line-height:1.25;font-weight:700;letter-spacing:-.012em;color:var(--td-fg)}
.td-goal{margin:.35em 0 0;max-width:78ch;font-size:.9em;line-height:1.6;color:var(--td-muted);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.td-progress{margin-top:.7em;display:flex;align-items:center;gap:.6em;flex-wrap:wrap;max-width:36em}
.td-progress-head{display:flex;align-items:center;gap:.55em}
.td-progress-pct{font:700 1.05em/1 var(--td-mono);font-variant-numeric:tabular-nums;color:var(--td-accent)}
.td-progress-bar{width:11em;height:.34em;border-radius:.2em;background:var(--td-panel3);overflow:hidden}
.td-progress-fill{height:100%;border-radius:.2em;background:var(--td-accent);transition:width .45s ease}
.td-progress-flags{display:flex;gap:.4em;flex-wrap:wrap}
.td-flag{font-size:.78em;padding:.2em .65em;border-radius:5em;border:1px solid var(--td-line);color:var(--td-muted);background:#fff}
.td-flag--blocked{color:var(--td-warn);border-color:#f0dfbc;background:#fffaf0}
.td-flag--gate{color:#0b7f93;border-color:#bfe3ea;background:#f1fbfd}
.td-head-right{display:flex;align-items:center;gap:.55em;flex-wrap:wrap;padding-top:.15em}
.td-host{display:flex;align-items:center;gap:.45em;flex-wrap:wrap;font-size:.8em;color:var(--td-dim)}
.td-pill{border:1px solid var(--td-line);border-radius:5em;padding:.24em .7em;background:var(--td-panel2);color:var(--td-muted);font-size:.9em;font-variant-numeric:tabular-nums;white-space:nowrap}
.td-pill--on{color:var(--td-ok);border-color:#c6e8d5;background:#f2fbf6}
.td-live-dot{width:.48em;height:.48em;border-radius:50%;background:var(--td-ok);display:inline-block;flex:none}
.td-btn{border:1px solid var(--td-line-2);background:#fff;color:var(--td-fg);border-radius:.5em;padding:.42em .9em;font-size:.86em;font-family:inherit;cursor:pointer;white-space:nowrap;transition:border-color .12s,background .12s,box-shadow .12s}
.td-btn:hover:not(:disabled){border-color:#b6c1d2;background:#fafcff;box-shadow:0 1px 2px rgba(16,24,40,.06)}
.td-btn:active:not(:disabled){background:#f2f4f8}
.td-btn:disabled{opacity:.45;cursor:not-allowed}
.td-btn--primary{background:var(--td-accent);border-color:var(--td-accent);color:#fff;font-weight:600}
.td-btn--primary:hover:not(:disabled){background:#1d55d0;border-color:#1d55d0}
.td-btn--danger{color:var(--td-bad);border-color:#eed3d5}
.td-btn--danger:hover:not(:disabled){border-color:#dfa3a7;background:#fdf7f7}

/* Stat pills, as on the proposal board: label + number, no heavy tiles. */
.td-metrics{display:flex;gap:.5em;flex-wrap:wrap}
.td-metric{display:inline-flex;align-items:baseline;gap:.42em;border:1px solid var(--td-line);border-radius:.55em;background:var(--td-panel);padding:.4em .8em}
.td-metric .k{font-size:.8em;color:var(--td-muted)}
.td-metric .v{font:700 1.1em/1 var(--td-mono);font-variant-numeric:tabular-nums;color:var(--td-fg)}
.td-metric .s{display:none}
.td-metric--ok .v{color:var(--td-ok)}
.td-metric--warn .v{color:var(--td-warn)}
.td-metric--bad .v{color:var(--td-bad)}
.td-metric--accent .v{color:var(--td-accent)}

/* Sections and the rail: quiet containers, generous gutters. */
.td-section{display:flex;flex-direction:column;gap:.8em;border:1px solid var(--td-line);border-radius:.8em;background:var(--td-panel);padding:1em 1.15em}
.td-section-head{display:flex;align-items:baseline;gap:.6em;flex-wrap:wrap}
.td-section-title{margin:0;font-size:.8em;letter-spacing:.1em;text-transform:uppercase;color:var(--td-muted);font-weight:700}
.td-section-count{font:600 .76em/1 var(--td-mono);color:var(--td-muted);background:var(--td-panel3);border-radius:.3em;padding:.25em .5em}
.td-members{display:grid;grid-template-columns:repeat(auto-fill,minmax(19em,1fr));gap:.75em}
.td-member{border:1px solid var(--td-line);border-radius:.7em;background:var(--td-panel2);padding:.9em 1em;display:flex;flex-direction:column;gap:.6em;transition:border-color .12s,background .12s}
.td-member:hover{border-color:var(--td-line-2);background:#fbfcfe}
.td-member-head{display:flex;align-items:center;gap:.55em;flex-wrap:wrap}
.td-name{font-size:1em;font-weight:650}
.td-badge{font:700 .74em/1 var(--td-mono);letter-spacing:.05em;text-transform:uppercase;border-radius:.28em;padding:.28em .5em;background:var(--td-accent-soft);color:var(--td-blue);white-space:nowrap;flex:none}
.td-badge--lead{background:#fdf4e2;color:var(--td-warn)}
.td-badge--pm{background:#f5eefc;color:var(--td-purple)}
.td-badge--dev{background:var(--td-accent-soft);color:var(--td-blue)}
.td-badge--tester{background:#e9f8f4;color:var(--td-mint)}
.td-member .td-status{margin-left:auto}
.td-dot{width:.5em;height:.5em;border-radius:50%;flex:none;display:inline-block;background:var(--td-dim)}
.td-dot--working{background:var(--td-accent);box-shadow:0 0 0 3px rgba(37,99,235,.14)}
.td-dot--idle{background:var(--td-ok)}
.td-dot--offline{background:#c2cad8}
.td-duty{border-top:1px dashed var(--td-line);padding-top:.55em;font-size:.86em;color:var(--td-muted);line-height:1.55}
.td-duty-id{font-family:var(--td-mono);font-size:.9em;color:var(--td-dim);font-variant-numeric:tabular-nums}
.td-meta{display:flex;gap:.35em .85em;flex-wrap:wrap;font-size:.8em;color:var(--td-dim);font-variant-numeric:tabular-nums}

/* Task cards: one card = one summary, details only when needed. */
.td-tasktools{display:inline-flex;align-items:center;gap:.5em}
.td-card{border:1px solid var(--td-line);border-radius:.7em;background:#fff;padding:.85em .9em;display:flex;flex-direction:column;gap:.6em;box-shadow:0 1px 2px rgba(16,24,40,.03)}
.td-card:hover{border-color:var(--td-line-2);box-shadow:0 2px 10px rgba(16,24,40,.05)}
.td-card-head{display:flex;align-items:flex-start;gap:.55em}
.td-card-title{font-size:.96em;line-height:1.45;flex:1;color:var(--td-fg);font-weight:550}
.td-status{font-size:.76em;border-radius:5em;padding:.18em .62em;border:1px solid var(--td-line);color:var(--td-muted);white-space:nowrap;margin:0;background:#fff;font-variant-numeric:tabular-nums}
.td-status--open{color:var(--td-muted);border-color:#dde2ea;background:#f7f8fb}
.td-status--proposed{color:#8a5a12;border-color:#efdcb4;background:#fdf9ef}
.td-status--claimed{color:var(--td-warn);border-color:#f0dfbc;background:#fffaf0}
.td-status--review{color:var(--td-purple);border-color:#e0d3f2;background:#f9f5fe}
.td-status--verified{color:#0b7f93;border-color:#bfe3ea;background:#f1fbfd}
.td-status--done{color:var(--td-ok);border-color:#c6e8d5;background:#f2fbf5}
.td-card-meta{display:flex;flex-wrap:wrap;gap:.3em .75em;font-size:.8em;color:var(--td-muted);font-variant-numeric:tabular-nums}
.td-card-acceptance{font-size:.84em;color:var(--td-muted);line-height:1.6;background:var(--td-panel2);border:1px solid var(--td-line);border-left:3px solid var(--td-accent);border-radius:.35em;padding:.5em .65em}
.td-card-actions{gap:.4em;flex-wrap:wrap}
.td-card-actions .td-select{flex:0 1 auto;min-width:6em;max-width:10em;padding:.34em .4em;font-size:.82em}
.td-card-note{font-size:.82em;line-height:1.55;border-radius:.4em;padding:.5em .65em}
.td-card-note--verify{color:#6a41a8;background:#f7f2fd;border:1px solid #e4d7f6}
.td-card-detail{font-size:.88em;color:var(--td-fg);background:var(--td-panel2);border:1px solid var(--td-line);border-radius:.45em;padding:.55em .7em;margin-bottom:.45em}
.td-card-detail-md .td-md-p:last-child{margin-bottom:0}
.td-card-scope{display:flex;flex-wrap:wrap;align-items:center;gap:.35em;font-size:.8em;color:var(--td-muted);margin-bottom:.45em}
.td-card-scope-label{color:var(--td-dim)}
.td-scope-chip{font-family:var(--td-mono);font-size:.95em;background:var(--td-panel3);border-radius:.35em;padding:.1em .45em}
.td-card-note--archive{color:var(--td-warn,#8a6d1f);background:#fdfaef;border:1px solid #ecdfb6}
.td-card-note--counter{color:#8a5a12;background:#fdf9ef;border:1px solid #efdcb4}
.td-hint{font-size:.8em;color:var(--td-dim);letter-spacing:.02em}
/* Discussion is a conversation, not a wall of text: each person's reply is a
   separate block with its own byline, breathing room and a hairline divider. */
.td-thread{display:flex;flex-direction:column;gap:0;margin-top:.15em}
.td-thread-entry{display:flex;flex-direction:column;gap:.35em;padding:.7em 0 .8em;border-top:1px solid var(--td-line)}
.td-thread-more{align-self:flex-start;margin-top:.4em;border:0;background:none;padding:0;color:var(--td-accent);font:inherit;font-size:.82em;cursor:pointer}
.td-thread-more:hover{text-decoration:underline}
.td-thread-entry:last-child{padding-bottom:.15em}
.td-thread-head{display:flex;align-items:center;gap:.6em}
.td-thread-from{font:700 .72em/1.4 var(--td-mono);color:var(--td-accent);text-transform:uppercase;letter-spacing:.04em;
  flex:none;border-radius:5em;background:var(--td-accent-soft);padding:.1em .6em}
.td-thread-at{font-size:.72em;color:var(--td-dim);font-variant-numeric:tabular-nums}
.td-thread-text{font-size:.86em;line-height:1.65;color:var(--td-muted);padding-left:.75em;border-left:2px solid var(--td-line-2);min-width:0;overflow-wrap:anywhere}
/* One reading surface for Markdown replies, reports and documents: grouped
   lists, hard line breaks and long words stay inside their card. */
.td-md{min-width:0;overflow-wrap:anywhere;word-break:break-word}
.td-md p{margin:.25em 0;white-space:pre-line}
.td-md-head{margin:.5em 0 .2em;font-size:1em;font-weight:650;color:var(--td-fg)}
.td-md-list{margin:.3em 0;padding-left:1.4em}
.td-md-list li{margin:.12em 0}
.td-md-list li::marker{color:var(--td-dim)}
.td-md-quote{margin:.3em 0;padding:.1em 0 .1em .7em;border-left:2px solid var(--td-accent);color:var(--td-muted)}
.td-md strong{font-weight:650;color:var(--td-fg)}
.td-md a.td-md-link{color:var(--td-accent);text-decoration:underline;text-underline-offset:2px}
.td-md a.td-md-link:hover{text-decoration-thickness:2px}
.td-md .td-md-del{color:var(--td-muted)}
.td-md code{font-family:var(--td-mono);font-size:.92em;background:var(--td-panel2);border-radius:.3em;padding:.06em .32em}
.td-md-code{margin:.35em 0;padding:.5em .7em;border-radius:.45em;background:var(--td-panel2);overflow-x:auto;font-family:var(--td-mono);font-size:.86em;line-height:1.5}
.td-md-code code{background:none;padding:0}
.td-card-actions .td-btn{font-size:.82em;padding:.34em .65em;border-radius:.4em}
.td-card-form{gap:.5em;display:flex;flex-direction:column}
.td-inbox{display:flex;flex-direction:column;gap:1.4em;min-width:0}
.td-asks{display:flex;flex-direction:column;gap:.6em}
.td-ask{border:1px solid #e0d3f2;border-radius:.6em;padding:.7em .85em;background:#faf7fe;font-size:.9em;line-height:1.6;display:flex;flex-direction:column;gap:.5em}
.td-ask-from{font-size:.8em;color:var(--td-purple);display:block;font-family:var(--td-mono)}
.td-empty{font-size:.88em;color:var(--td-dim);padding:.5em .15em}
.td-notice{border:1px solid var(--td-line);border-radius:.7em;background:var(--td-panel2);padding:.9em 1em;font-size:.9em;color:var(--td-muted)}
.td-notice--error{color:var(--td-bad);border-color:#eed3d5;background:#fdf6f6}
.td-form{border:1px solid var(--td-line);border-radius:.7em;background:var(--td-panel2);padding:.9em 1em;display:flex;flex-direction:column;gap:.65em}
.td-form-title{margin:0;font-size:.94em;font-weight:650}
.td-form-hint{margin:0;font-size:.82em;line-height:1.6;color:var(--td-dim);max-width:80ch}
.td-row{display:flex;align-items:center;gap:.6em;flex-wrap:wrap}
.td-input,.td-select{border:1px solid var(--td-line-2);background:#fff;color:var(--td-fg);border-radius:.45em;padding:.42em .7em;font-size:.88em;font-family:inherit;min-width:8em;outline:none;transition:border-color .12s,box-shadow .12s}
.td-input:focus,.td-select:focus{border-color:#9dc0f5;box-shadow:0 0 0 3px rgba(37,99,235,.12)}
.td-input--grow{flex:1;min-width:12em}
.td-input::placeholder{color:var(--td-dim)}
.td-block{margin:0;padding:.75em .85em;border-radius:.45em;border:1px solid var(--td-line);background:var(--td-panel3);font-family:var(--td-mono);font-size:.84em;line-height:1.7;white-space:pre-wrap;word-break:break-all;color:#0a6d59}
.td-notices{display:flex;flex-direction:column;gap:0;max-height:18em;overflow:auto}
.td-notice-item{border-left:2px solid var(--td-line-2);padding:.7em 0 .75em .85em;border-bottom:1px solid var(--td-line);font-size:.88em;line-height:1.65;display:flex;flex-direction:column;gap:.35em;color:var(--td-muted)}
.td-notice-item:last-child{border-bottom:0;padding-bottom:.15em}
.td-activity{display:flex;flex-direction:column;gap:.35em}
.td-activity-row{display:flex;align-items:baseline;gap:.55em;font-size:.84em;color:var(--td-muted);flex-wrap:wrap}
.td-activity-kind{flex:0 0 auto;font-size:.92em;padding:0 .4em;border-radius:.35em;background:var(--td-panel3);color:var(--td-fg)}
.td-activity-detail{color:var(--td-fg);word-break:break-word}
.td-activity-at{margin-left:auto;color:var(--td-dim)}
.td-notice-kind{display:inline-block;margin-right:.5em;padding:0 .45em;border-radius:.35em;font-size:.92em;border:1px solid var(--td-line-2);color:var(--td-muted);background:var(--td-panel2)}
.td-notice-kind--question{color:#8a5a12;border-color:#efdcb4;background:#fdf9ef}
.td-notice-kind--answer{color:#147a4b;border-color:#c6e8d5;background:#eafaf0}
.td-notice-item-head{font-size:.74em;color:var(--td-dim);font-family:var(--td-mono);font-variant-numeric:tabular-nums}
.td-error{font-size:.88em;color:var(--td-bad);border:1px solid #eed3d5;background:#fdf6f6;border-radius:.5em;padding:.6em .8em}
/* A stale board is a warning, not a failure: the numbers on screen were true a
   moment ago and the panel is still usable, so it must not wear the error red. */
.td-artifact-draft{font-size:.78em;padding:0 .35em;border-radius:.3em;border:1px dashed var(--td-line-2);color:var(--td-warn,#8a6d1f);background:#fdfaef}
.td-artifact-task,.td-artifact-publish,.td-artifact-versions{align-self:center;border:1px solid var(--td-line-2);background:var(--td-panel2);color:var(--td-muted);border-radius:.4em;padding:.15em .5em;font:inherit;font-size:.8em;cursor:pointer}
.td-artifact-task:hover,.td-artifact-publish:hover,.td-artifact-versions:hover{border-color:var(--td-accent);color:var(--td-accent)}
.td-artifact-history{border:1px solid var(--td-line);border-radius:.5em;padding:.5em .7em;margin-bottom:.6em;background:var(--td-panel2)}
.td-artifact-history-head{font-size:.8em;color:var(--td-dim);margin-bottom:.3em}
.td-artifact-history-row{display:flex;align-items:center;gap:.6em;font-size:.82em;color:var(--td-muted);padding:.15em 0}
.td-artifact-history-rev{font-family:var(--td-mono);color:var(--td-fg)}
.td-artifact-history-meta{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-artifact-restore{border:0;background:none;padding:0;color:var(--td-accent);font:inherit;font-size:.95em;cursor:pointer}
.td-artifact-restore:hover{text-decoration:underline}
.td-error--stale{color:var(--td-warn,#8a6d1f);border-color:#ecdfb6;background:#fdfaef;flex:0 0 auto;margin-bottom:.6em}
.td-spacer{flex:1}
@keyframes td-pulse{0%,100%{opacity:1}50%{opacity:.55}}
.td-busy{animation:td-pulse 1.1s ease-in-out infinite}

/* Gantt: one row per task, drawn from its own timestamps. A bar is a door: a
   risk you can see but not open is only a picture. */
.td-bar--pick{cursor:pointer;font:inherit}
.td-bar--pick:hover{outline:2px solid var(--td-accent-soft);outline-offset:1px}
.td-gantt{--td-gantt-name-w:12em;display:flex;flex-direction:column;gap:.35em;border:1px solid var(--td-line);border-radius:.65em;background:#fff;padding:.8em .9em .9em}
/* The task column is pinned; only the date area scrolls, at a width that gives
   every tick room instead of squeezing the whole span into the detail pane. */
.td-gantt-scroll{min-width:0;overflow-x:auto;overflow-y:hidden}
.td-gantt-inner{display:flex;flex-direction:column;gap:.35em;width:max-content;min-width:100%}
.td-gantt-axis,.td-gantt-row{display:flex;align-items:center;gap:0;min-width:max-content}
.td-gantt-axis{align-items:flex-end;padding-bottom:.35em;border-bottom:1px solid var(--td-line)}
.td-gantt-range,.td-gantt-name{position:sticky;left:0;z-index:2;box-sizing:border-box;flex:0 0 var(--td-gantt-name-w);width:var(--td-gantt-name-w);
  background:#fff;padding-right:.7em;border-right:1px solid var(--td-line)}
.td-gantt-range{font:.78em/1.4 var(--td-mono);color:var(--td-dim);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.td-gantt-ticks{position:relative;flex:none;height:1.15em;font:.76em/1 var(--td-mono);color:var(--td-dim);font-variant-numeric:tabular-nums}
.td-gantt-tick{position:absolute;top:0;transform:translateX(-50%);white-space:nowrap}
.td-gantt-tick--first{transform:none}
.td-gantt-tick--last{transform:translateX(-100%)}
.td-gantt-row{display:flex}
.td-gantt-name{display:flex;align-items:center;gap:.4em;min-width:0;font-size:.86em;color:var(--td-fg)}
.td-gantt-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-gantt-title--done{color:var(--td-muted)}
.td-gantt-owner{font-size:.9em;color:var(--td-dim);flex:none;font-variant-numeric:tabular-nums}
.td-gantt-track{position:relative;flex:none;box-sizing:border-box;height:1.5em;border-radius:.35em;background:#f6f8fb;
  background-image:linear-gradient(90deg,#e9edf4 1px,transparent 1px);background-size:25% 100%;overflow:hidden}
.td-bar-out{position:absolute;top:.28em;height:.95em;display:flex;align-items:center;font-size:.76em;line-height:1;color:var(--td-muted);white-space:nowrap;pointer-events:none;font-variant-numeric:tabular-nums}
.td-bar{position:absolute;top:.28em;height:.95em;border-radius:.35em;display:flex;align-items:center;padding:0 .4em;overflow:hidden;
  font-size:.76em;line-height:1;font-variant-numeric:tabular-nums;white-space:nowrap;
  border:1px solid transparent;transition:filter .12s}
.td-bar:hover{filter:brightness(.97)}
.td-bar--open{background:#eef1f7;border-color:#dde2ea;color:var(--td-muted)}
.td-bar--proposed{background:#fdf9ef;border-color:#efdcb4;color:#8a5a12}
.td-bar--claimed{background:#fdf5e4;border-color:#f0dfbc;color:var(--td-warn)}
.td-bar--review{background:#f7f0fd;border-color:#e0d3f2;color:var(--td-purple)}
.td-bar--verified{background:#eefafc;border-color:#bfe3ea;color:#0b7f93}
.td-bar--done{background:#eafaf0;border-color:#c6e8d5;color:#147a4b}
.td-gantt-now{position:absolute;top:0;bottom:0;width:1px;background:var(--td-bad);opacity:.55;z-index:1}
.td-gantt-legend{display:flex;gap:.4em 1em;flex-wrap:wrap;padding-top:.55em;margin-top:.25em;border-top:1px dashed var(--td-line);font-size:.8em;color:var(--td-dim)}
.td-legend{display:inline-flex;align-items:center;gap:.35em}
.td-swatch{width:.7em;height:.7em;border-radius:.2em;border:1px solid transparent;display:inline-block}
.td-swatch--open{background:#eef1f7;border-color:#dde2ea}
.td-swatch--proposed{background:#fdf9ef;border-color:#efdcb4}
.td-swatch--claimed{background:#fdf5e4;border-color:#f0dfbc}
.td-swatch--review{background:#f7f0fd;border-color:#e0d3f2}
.td-swatch--verified{background:#eefafc;border-color:#bfe3ea}
.td-swatch--done{background:#eafaf0;border-color:#c6e8d5}
.td-swatch--now{background:var(--td-bad);opacity:.55;width:.12em;height:.85em;border-radius:1px}

/* Task center: one queue across teams; a row opens in place. */
.td-filters{display:flex;align-items:flex-end;justify-content:space-between;gap:.6em .9em;flex-wrap:wrap;border:1px solid var(--td-line);
  border-radius:.7em;background:#fff;padding:.8em .9em;box-shadow:var(--td-shadow)}
.td-filters .td-input,.td-filters .td-select{height:2.35em;min-width:9em}
.td-filters .td-input{flex:1 1 18em;width:18em;min-width:12em}
.td-filters-right{display:flex;align-items:flex-end;gap:.6em;flex-wrap:wrap}
.td-filter{display:flex;flex-direction:column;gap:.3em}
.td-filter-label{font-size:.76em;letter-spacing:.08em;text-transform:uppercase;color:var(--td-dim);font-weight:700}
.td-filter .td-select{min-width:7.5em}
.td-table{display:flex;flex-direction:column;border:1px solid var(--td-line);border-radius:.65em;overflow:hidden;background:#fff;
  /* The table lives in the detail pane, which is ~46% of a 960px column: a
     viewport media query said "there is room" while the pane was 400px wide,
     so the last columns (the update age) were laid out past the edge and
     clipped. Columns now follow the container, not the window. */
  container-type:inline-size}
.td-task-row{border-bottom:1px solid var(--td-line)}
.td-task-row:last-child{border-bottom:0}
.td-task-row:hover{background:#fafcff}
/* Every column is either fixed (auto) or allowed to shrink (minmax(0,1fr)),
   so the row can never outgrow its pane and hide a trailing column. */
.td-task-line{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto 1.2em;align-items:center;gap:.7em;
  width:100%;padding:.6em .85em;border:0;background:transparent;font:inherit;color:inherit;text-align:left;cursor:pointer}
.td-task-line:focus-visible{outline:2px solid var(--td-accent);outline-offset:-2px}
.td-task-main{display:flex;flex-direction:column;min-width:0}
.td-task-title{font-size:.94em;line-height:1.45;color:var(--td-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-task-sub{font-size:.78em;color:var(--td-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-task-accept{display:none;font-size:.82em;color:var(--td-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-left:1px solid var(--td-line);padding-left:.7em}
.td-task-lane,.td-task-owner,.td-task-age{font-size:.84em;color:var(--td-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* The lane and the acceptance check are the first columns to go when the pane
   is tight; the update age is the one a reader always wants, so it stays. */
.td-task-lane{display:none}
.td-task-age{font-variant-numeric:tabular-nums;text-align:right;min-width:2.6em}
.td-task-chevron{font-size:.8em;color:var(--td-dim);text-align:right}
.td-task-row--open{background:#fcfdfe}
.td-task-row--open .td-task-line{background:var(--td-tint)}
.td-task-detail{padding:.2em .95em 1em;border-top:1px dashed var(--td-line);background:#fcfdfe}
.td-card--compact{border:0;background:transparent;box-shadow:none;padding:.6em 0 0;gap:.6em}

.td-deps{flex-wrap:wrap;align-items:center;gap:.4em}
.td-deps .td-btn{font-size:.84em;padding:.35em .7em}
.td-groups{display:flex;flex-wrap:wrap;gap:.6em;margin:.2em 0 .3em}
.td-group{display:flex;flex-direction:column;gap:.4em;border:1px solid var(--td-line);border-radius:.6em;background:#fff;flex:1 1 12em;max-width:26em;
  padding:.6em .75em;text-align:left;font:inherit;color:inherit;cursor:pointer;min-width:0}
.td-group:hover{border-color:var(--td-line-2)}
.td-group--on{border-color:#cfe0fb;background:var(--td-tint)}
.td-group-top{display:flex;align-items:center;gap:.45em;min-width:0}
.td-group-bar{height:.25em;border-radius:1em;background:var(--td-panel3);overflow:hidden}
.td-group-bar > i{display:block;height:100%;background:var(--td-accent);border-radius:1em}
.td-group-foot{display:flex;justify-content:space-between;gap:.5em;font-size:.76em;color:var(--td-dim);font-variant-numeric:tabular-nums;min-width:0}
.td-group-foot > span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-group-free{color:var(--td-mint)}
/* Project documents: a read-only version list. One row per file, path first,
   revision and hash after — enough to tell two versions apart without text. */
.td-docs{margin:.3em 0 .5em;border:1px solid var(--td-line);border-radius:.6em;background:#fff;padding:.5em .7em}
.td-docs-title{margin:0;font-size:.82em;font-weight:600;color:var(--td-fg)}
.td-docs-list{display:flex;flex-direction:column;gap:.15em;margin-top:.35em}
.td-docs-row{display:grid;grid-template-columns:minmax(0,1fr) 3em 5.2em 5.5em minmax(0,6em);gap:.5em;align-items:center;font-size:.78em;font-variant-numeric:tabular-nums;padding:.18em 0;border-top:1px solid var(--td-panel3)}
.td-docs-row:first-child{border-top:none}
.td-docs-path{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--td-fg)}
.td-docs-rev{color:var(--td-accent);font-weight:600}
.td-docs-sha,.td-docs-bytes,.td-docs-by{color:var(--td-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-artifact-groups{display:flex;flex-direction:column;gap:.7em;margin-top:.4em;min-width:0}
.td-artifact-group{display:flex;flex-direction:column;min-width:0}
.td-artifact-group-title{margin:0;font-size:.7em;letter-spacing:.08em;font-weight:700;color:var(--td-dim)}
.td-artifact-grid{display:flex;flex-direction:column;margin-top:.25em;min-width:0}
.td-artifact-row{display:flex;align-items:center;gap:.35em;border-bottom:1px solid var(--td-line);min-width:0}
.td-artifact-row:last-child{border-bottom:0}
.td-artifact{display:flex;flex-direction:row;align-items:center;gap:.6em;flex:1 1 auto;text-align:left;background:transparent;border:0;border-radius:0;padding:.32em .1em;color:var(--td-fg);font:inherit;cursor:pointer;min-width:0}
.td-artifact:hover,.td-artifact:focus-visible{color:var(--td-accent);outline:none}
.td-artifact-download{flex:0 0 auto;width:24px;height:24px;display:grid;place-items:center;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--td-dim);font:inherit;cursor:pointer;padding:0}
.td-artifact-download svg{width:15px;height:15px;display:block}
@media (hover:hover){.td-artifact-download:hover{background:var(--td-panel2);color:var(--td-accent);border-color:var(--td-line)}}
.td-artifact-download:focus-visible{outline:2px solid var(--td-accent);outline-offset:1px}
.td-artifact-name{flex:1 1 auto;min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-artifact-meta,.td-artifact-by{flex:0 1 auto;min-width:0;color:var(--td-dim);font-size:.74em;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-artifact-reader{margin:.35em 0 .5em;border:1px solid var(--td-accent);border-radius:.6em;background:#fff;padding:.6em .75em;max-height:24em;overflow:auto}
.td-artifact-head{display:flex;align-items:center;gap:.5em;flex-wrap:wrap;border-bottom:1px solid var(--td-line);padding-bottom:.35em;margin-bottom:.4em}
.td-artifact-close{flex:0 0 auto;margin-left:auto;width:22px;height:22px;display:grid;place-items:center;border:1px solid var(--td-line);border-radius:6px;background:#fff;color:var(--td-dim);font:inherit;font-size:14px;line-height:1;cursor:pointer}
@media (hover:hover){.td-artifact-close:hover{background:var(--td-panel2);color:var(--td-fg)}}
.td-artifact-title{font-size:.86em;font-weight:600;color:var(--td-fg);margin:0}
.td-artifact-kind{flex:0 0 auto;font-size:.68em;font-weight:600;color:var(--td-accent);background:var(--td-panel3);border-radius:.3em;padding:.15em .45em}
.td-artifact-body{font-size:.8em;line-height:1.5;color:var(--td-fg);margin:0}
.td-card-group{display:flex;align-items:center;gap:.4em;margin-top:.1em;font-size:.8em;color:var(--td-muted)}
.td-group-head{display:flex;align-items:center;gap:.55em;padding:.6em .85em;margin-top:.4em;border-top:1px solid var(--td-line);
  background:var(--td-panel2);font-size:.82em;color:var(--td-muted)}
.td-group-head:first-child{border-top:0;margin-top:0}
.td-group-kind{font:700 .72em/1 var(--td-mono);letter-spacing:.04em;text-transform:uppercase;border-radius:4px;padding:.24em .45em;background:#fff;border:1px solid var(--td-line)}
.td-group-kind--clarify{color:#8a5a00;border-color:#f0dcb6;background:#fffaf0}
.td-group-kind--frontend{color:var(--td-blue);border-color:#cfdffb;background:#f4f8ff}
.td-group-kind--backend{color:var(--td-purple);border-color:#e0d3f2;background:#f9f5fe}
.td-group-kind--test{color:var(--td-mint);border-color:#bfe4da;background:#f2fbf8}
.td-group-name{font-weight:650;color:var(--td-fg)}
.td-group-meta{margin-left:auto;font-variant-numeric:tabular-nums;color:var(--td-dim)}
.td-group-blocked{color:var(--td-warn)}

/* Views: underline tabs, no dividers between the categories. */
.td-views{display:flex;gap:.15em;border-bottom:1px solid var(--td-line);padding:0 .1em;flex-wrap:wrap}
.td-view-btn{flex:0 0 auto;display:inline-flex;align-items:center;gap:.42em;border:0;background:transparent;border-radius:0;
  padding:.55em .85em;font:inherit;font-size:.9em;color:var(--td-muted);cursor:pointer;white-space:nowrap;
  border-bottom:2px solid transparent;transition:color .12s,border-color .12s}
.td-view-btn:hover{color:var(--td-fg)}
.td-view-btn--on{color:var(--td-accent);font-weight:650;border-bottom-color:var(--td-accent)}
.td-view-n{font:600 .72em/1 var(--td-mono);background:var(--td-panel3);color:var(--td-muted);border-radius:1em;padding:.22em .45em;font-variant-numeric:tabular-nums}
.td-view-btn--on .td-view-n{background:var(--td-accent-soft);color:var(--td-accent)}

.td-attn{display:flex;flex-direction:column;gap:.4em}
.td-attn-more{align-self:flex-start;border:0;background:none;padding:.25em .1em;color:var(--td-accent);
  font:inherit;font-size:.84em;cursor:pointer}
@media (hover:hover){.td-attn-more:hover{text-decoration:underline}}
.td-attn-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto;align-items:center;gap:.75em;width:100%;
  border:1px solid var(--td-line);border-radius:.5em;background:#fff;padding:.55em .7em;text-align:left;font:inherit;color:inherit;cursor:pointer}
.td-attn-row:hover{border-color:var(--td-line-2);background:#fafcff}
.td-attn-kind{font-size:.74em;border-radius:5em;padding:.2em .6em;border:1px solid var(--td-line);color:var(--td-muted);white-space:nowrap;font-weight:600}
.td-attn-kind--accept{color:#0b7f93;border-color:#bfe3ea;background:#f1fbfd}
.td-attn-kind--verify{color:var(--td-purple);border-color:#e0d3f2;background:#f9f5fe}
.td-attn-kind--late{color:var(--td-bad);border-color:#eed3d5;background:#fdf4f4}
.td-pri{font-size:.86em;padding:0 .4em;border-radius:.35em;border:1px solid var(--td-line-2);color:var(--td-muted)}
.td-pri--high{color:#8a5a12;border-color:#efdcb4;background:#fdf9ef}
.td-pri--urgent{color:var(--td-bad);border-color:#eed3d5;background:#fdf4f4}
.td-templates{flex-wrap:wrap;align-items:center;gap:.4em;margin-top:.3em}
.td-templates-label{font-size:.82em;color:var(--td-dim)}
.td-card-parent{font-size:.8em;color:var(--td-dim);margin:.1em 0 .3em}
.td-card-subtasks{font-size:.8em;color:var(--td-muted);margin:.1em 0 .35em}
.td-card-attachments{display:flex;flex-wrap:wrap;gap:.4em;margin:.1em 0 .45em}
.td-card-attachment{font-size:.82em;color:var(--td-accent);border:1px solid var(--td-line-2);border-radius:.4em;padding:.05em .45em;text-decoration:none;background:var(--td-panel2)}
.td-card-attachment:hover{border-color:var(--td-accent)}
.td-card-plan{display:flex;flex-wrap:wrap;align-items:center;gap:.4em;font-size:.86em;margin:.1em 0 .45em}
.td-due{font-size:.86em;color:var(--td-muted)}
.td-due--late{color:var(--td-bad);font-weight:600}
.td-wd{font-size:.86em;padding:0 .4em;border-radius:.35em;border:1px dashed var(--td-line-2);color:var(--td-dim)}
.td-confirm{font-size:.86em;padding:0 .4em;border-radius:.35em;border:1px solid var(--td-line-2);color:var(--td-muted)}
.td-confirm--pending{color:#8a5a12;border-color:#efdcb4;background:#fdf9ef}
.td-confirm--approved{color:#147a4b;border-color:#c6e8d5;background:#eafaf0}
.td-confirm--rejected,.td-confirm--expired{color:var(--td-bad);border-color:#eed3d5;background:#fdf4f4}
.td-attn-kind--blocked{color:var(--td-warn,#8a6d1f);border-color:#ecdfb6;background:#fdfaef}
.td-attn-kind--ask{color:var(--td-blue);border-color:#cfdffb;background:#f4f8ff}
.td-attn-kind--offline{color:var(--td-warn);border-color:#f0dfbc;background:#fffaf0}
.td-attn-main{display:flex;flex-direction:column;min-width:0}
.td-attn-title{font-size:.9em;line-height:1.45;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-attn-sub{font-size:.76em;color:var(--td-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.td-attn-team{font-size:.78em;color:var(--td-dim);white-space:nowrap;max-width:9em;overflow:hidden;text-overflow:ellipsis}
.td-attn-go{font-size:.78em;color:var(--td-dim);white-space:nowrap}
.td-attn-row:hover .td-attn-go{color:var(--td-accent)}

.td-teamgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(14.5em,1fr));gap:.7em}
.td-teamcard{display:flex;flex-direction:column;gap:.5em;border:1px solid var(--td-line);border-radius:.6em;background:#fff;
  padding:.8em .9em;text-align:left;font:inherit;color:inherit;cursor:pointer;transition:border-color .12s,box-shadow .12s}
.td-teamcard:hover{border-color:#cfe0fb;box-shadow:var(--td-shadow)}
.td-teamcard-head{display:flex;align-items:baseline;justify-content:space-between;gap:.5em}
.td-teamcard-name{font-size:.96em;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-teamcard-pct{font:700 .96em/1 var(--td-mono);color:var(--td-accent);font-variant-numeric:tabular-nums;flex:none}
.td-teamcard-goal{font-size:.8em;line-height:1.55;color:var(--td-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.td-teamcard .td-progress-bar{height:.28em}
.td-teamcard-foot{display:flex;gap:.35em .75em;flex-wrap:wrap;font-size:.76em;color:var(--td-dim);font-variant-numeric:tabular-nums;align-items:center}
.td-progress-fill{display:block}
.td-crew{display:flex;gap:.4em;flex-wrap:wrap}
.td-crew-chip{display:inline-flex;align-items:center;gap:.4em;border:1px solid var(--td-line);border-radius:5em;padding:.28em .7em;
  font-size:.82em;background:#fff;color:var(--td-fg);white-space:nowrap}
.td-crew-role{font-size:.9em;color:var(--td-dim)}
.td-mine{display:grid;grid-template-columns:repeat(auto-fill,minmax(20em,1fr));gap:.7em}

.td-recent{display:flex;flex-direction:column}
.td-recent-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto;align-items:center;gap:.7em;
  border:0;border-top:1px solid var(--td-line);background:transparent;padding:.55em .1em;text-align:left;font:inherit;color:inherit;cursor:pointer}
.td-recent-row:first-child{border-top:0}
.td-recent-row:hover .td-recent-title{color:var(--td-accent)}
.td-recent-title{font-size:.9em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-recent-team,.td-recent-age{font-size:.78em;color:var(--td-dim);white-space:nowrap;font-variant-numeric:tabular-nums}

.td-section--flush{padding:.9em}
.td-invites{display:flex;flex-direction:column;gap:.35em;border-top:1px dashed var(--td-line);padding-top:.65em}
.td-invite-row{display:flex;gap:.7em;align-items:baseline;font-size:.82em;color:var(--td-muted);flex-wrap:wrap}
.td-invite-who{font-weight:600;color:var(--td-fg)}
.td-invite-code{font-family:var(--td-mono);letter-spacing:.1em;color:var(--td-accent);background:var(--td-accent-soft);border:1px solid #cfe0fb;border-radius:.3em;padding:.12em .5em}
.td-invite-note{color:var(--td-dim)}
.td-ask-block{display:flex;flex-direction:column;gap:.35em}
.td-ask-team{font-size:.76em;letter-spacing:.08em;text-transform:uppercase;color:var(--td-dim);font-weight:700}
.td-start{display:flex;flex-direction:column;gap:.7em;align-items:stretch}
/* Every create form is the same card: the title, one row of fields, then the
   create/collapse pair beneath it. The fields share their row evenly, so the
   text boxes land in the same place in every form. */
.td-form-fields{gap:.5em}
.td-form-fields .td-input--grow{flex:1 1 12em;min-width:9em}
.td-form-fields .td-select{flex:0 0 auto}
.td-form-actions{gap:.5em}
.td-panelform .td-form{border:0;background:transparent;padding:0}
.td-flash{color:var(--td-mint)}
.td-task-row--head .td-task-line{cursor:default;background:var(--td-panel2);font-size:.74em;letter-spacing:.09em;text-transform:uppercase;color:var(--td-dim);font-weight:700;padding:.4em .85em}
.td-task-row--head:hover{background:transparent}
.td-gantt-team{flex:none;max-width:8em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.86em;color:var(--td-dim);border-right:1px solid var(--td-line);padding-right:.45em}

@media (max-width: 1040px){
  .td-views{flex-wrap:nowrap;overflow-x:auto}
}
/* The task table answers to the pane it sits in, not to the window: the detail
   column is ~46% of a 960px page, so a 1400px window still leaves a 400px table.
   A viewport breakpoint used to switch on columns that could not fit, and the
   overflow was clipped — the "updated" column simply was not on screen. */
@container (min-width: 34em){
  .td-task-line{grid-template-columns:auto minmax(0,1fr) 4.5em auto auto 1.2em}
  .td-task-lane{display:block}
}
@container (min-width: 52em){
  .td-task-line{grid-template-columns:auto minmax(0,1.25fr) minmax(0,1fr) 4.5em auto auto 1.2em}
  .td-task-accept{display:block}
}
@media (max-width: 860px){
  .td-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}
  .td-gantt{--td-gantt-name-w:9em}
  .td-gantt-name .td-badge{display:none}
}

`

    const tagId = `dsh-team-desk/board.css`
    if (typeof document !== `undefined` && document.querySelector(`style[data-plugin-css=` + JSON.stringify(tagId) + `]`) === null) {
      const tag = document.createElement(`style`)
      tag.dataset.plugin = `dsh-team-desk`
      tag.dataset.pluginCss = tagId
      tag.textContent = css
      document.head.appendChild(tag)
    }

    let ctx

    /** "12s" / "3m" / "2h" — the panel only ever shows coarse ages. */
    function age(t, fromIso, nowIso) {
      if (fromIso === null || fromIso === undefined) return `—`
      const from = Date.parse(fromIso)
      const now = Date.parse(nowIso)
      if (Number.isNaN(from) || Number.isNaN(now)) return `—`
      const seconds = Math.max(0, Math.round((now - from) / 1000))
      if (seconds < 5) return t(`today`)
      if (seconds < 60) return t(`seconds`, { n: seconds })
      if (seconds < 3600) return t(`minutes`, { n: Math.round(seconds / 60) })
      if (seconds < 86400) return t(`hours`, { n: Math.round(seconds / 3600) })
      return t(`days`, { n: Math.round(seconds / 86400) })
    }

    /** Short session id: enough to correlate with a log, short enough to scan. */
    function shortId(id) {
      if (typeof id !== `string`) return `—`
      const clean = id.startsWith(`session-`) ? id.slice(8) : id
      return clean.length <= 12 ? clean : `${clean.slice(0, 8)}…`
    }

    function roleLabel(t, role) {
      if (role === `lead`) return t(`roleLead`)
      if (role === `pm`) return t(`rolePm`)
      if (role === `tester`) return t(`roleTester`)
      return t(`roleDev`)
    }

    /** The lane a member sits in: its role, or the preset that composed it. */
    function laneOf(member) {
      if (member === null || member === undefined) return null
      if (typeof member.lane === `string`) return member.lane
      return typeof member.role === `string` ? member.role : null
    }

    function isTester(member) {
      const lane = laneOf(member)
      return lane === `tester`
    }

    function isLeader(member) {
      const lane = laneOf(member)
      return lane === `lead` || lane === `pm`
    }

    function statusLabel(t, status) {
      return status === `working` ? t(`statusWorking`) : status === `idle` ? t(`statusIdle`) : t(`statusOffline`)
    }

    /** A task state is a different word from a member state: open/claimed/…. */
    function taskStatusLabel(t, status) {
      if (typeof status !== `string` || status === ``) return `—`
      return t(`status${status[0].toUpperCase()}${status.slice(1)}`)
    }

    /** A priority in one word, in the reader's language. */
    function priorityLabel(t, priority) {
      if (priority === `urgent`) return t(`priorityUrgent`)
      if (priority === `high`) return t(`priorityHigh`)
      if (priority === `low`) return t(`priorityLow`)
      return t(`priorityNormal`)
    }

    /** A deadline as a short local date, since the panel never asks for a time. */
    function dueLabel(iso) {
      const at = parseIso(iso)
      if (at === null) return String(iso ?? ``)
      return new Date(at).toLocaleDateString()
    }

    /** Minutes as hours when they add up, so "1h30" reads faster than "90m". */
    function minutesLabel(minutes) {
      const total = Math.round(Number(minutes) || 0)
      if (total < 60) return `${total}m`
      const hours = Math.floor(total / 60)
      const rest = total % 60
      return rest === 0 ? `${hours}h` : `${hours}h${String(rest).padStart(2, `0`)}`
    }

    /** One roster change, named the way the panel names it. */
    function eventKindLabel(t, kind) {
      if (kind === `invite`) return t(`eventInvite`)
      if (kind === `join`) return t(`eventJoin`)
      if (kind === `leave`) return t(`eventLeave`)
      if (kind === `dismiss`) return t(`eventDismiss`)
      if (kind === `revive`) return t(`eventRevive`)
      return t(`kindNotice`)
    }

    /** What one report is, in the words the panel already uses. */
    function noticeKindLabel(t, kind) {
      if (kind === `question`) return t(`kindQuestion`)
      if (kind === `answer`) return t(`kindAnswer`)
      return t(`kindNotice`)
    }

    function connection() {
      const found = typeof ctx.get === `function` ? ctx.get(`connection`) : undefined
      if (found === undefined) throw new Error(`connection unavailable`)
      return found
    }

    /**
     * One mutation. The carrier wants named arguments, not positional ones, so
     * the field is `request` — the one parameter of the Host's `act(request)`.
     */
    async function send(request) {
      const response = await connection().rpc.call(`/api`, `teamDesk/act`, { args: { request } })
      if (response?.ok !== true) throw new Error(response?.error?.message ?? `rejected`)
      return response.value
    }

    /**
     * The panel's whole state: the polled snapshot plus the outcome of the last
     * mutation. Reading and writing share one poll, so a click shows its effect
     * on the next tick even if the mutation returned early.
     */
    function useDesk() {
      const [state, setState] = react.useState({ snapshot: null, error: null, at: null, note: null, busy: false })
      const [nonce, setNonce] = react.useState(0)

      react.useEffect(() => {
        let alive = true
        // Polls overlap: a slow read is still in flight when the next tick
        // fires, and a write restarts this effect. Only the newest request may
        // settle, so an old reply can neither overwrite a newer board nor raise
        // an alarm that has already passed.
        let newest = 0
        const load = () => {
          const ticket = (newest += 1)
          const settle = (update) => {
            if (!alive || ticket !== newest) return
            setState(update)
          }
          // A failed read keeps the last board it managed to get. The panel is
          // watched all day; a hub that blinks for one tick must not empty the
          // screen and lose the reader's place. The failure shows as a banner
          // over the old board, and only a panel that never read anything falls
          // through to the error page.
          const fail = (message) => settle((previous) => ({ ...previous, error: message }))
          let call
          try {
            call = connection().rpc.call(`/api`, `teamDesk/board`, { args: {} })
          } catch (error) {
            fail(error instanceof Error ? error.message : String(error))
            return
          }
          call
            .then((response) => {
              if (response?.ok !== true) {
                fail(response?.error?.message ?? `rejected`)
                return
              }
              const value = response.value
              // The Host reports a member board it could not read as a snapshot
              // shaped `{ kind: 'error', reason }`, which is not a board at all.
              // Treating it as one made the page fall through to "create or join
              // a team" — the reader saw an empty first run instead of the hub
              // being unreachable, which reads as "joining never worked".
              if (value !== null && typeof value === `object` && value.kind === `error`) {
                fail(value.reason ?? `unavailable`)
                return
              }
              settle((previous) => ({
                ...previous,
                snapshot: value,
                error: null,
                at: new Date().toISOString(),
              }))
            })
            .catch((reason) => fail(reason instanceof Error ? reason.message : String(reason)))
        }
        load()
        const timer = setInterval(load, 3000)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [nonce])

      // One mutation at a time. Pressing Enter in a text field calls the same
      // submit the button does, so two presses could both pass the `busy` check
      // before React repainted — which sent the same acceptance or the same
      // message twice. The cell is read synchronously, so the second press loses.
      const [flight] = react.useState({ busy: false })
      const act = react.useCallback(async (request) => {
        if (flight.busy === true) return undefined
        flight.busy = true
        setState((previous) => ({ ...previous, busy: true, note: null }))
        try {
          const value = await send(request)
          setState((previous) => ({ ...previous, busy: false, note: null }))
          setNonce((count) => count + 1)
          return value
        } catch (error) {
          setState((previous) => ({
            ...previous,
            busy: false,
            note: error instanceof Error ? error.message : String(error),
          }))
          return undefined
        } finally {
          flight.busy = false
        }
      }, [])

      return { ...state, act, refresh: () => setNonce((value) => value + 1) }
    }

    function Btn({ onClick, children, disabled, tone, title }) {
      const className = tone === `danger`
        ? `td-btn td-btn--danger`
        : tone === `primary`
          ? `td-btn td-btn--primary`
          : `td-btn`
      return h(`button`, { type: `button`, className, title, disabled: disabled === true, onClick }, children)
    }

    /**
     * A destructive verb that costs two clicks. Dismissing a seat and leaving a
     * team cannot be undone from the page, and both used to fire on the first
     * click — one mis-tap removed a member mid-project.
     */
    function Danger({ label, confirm, onConfirm, disabled, title, t }) {
      const [armed, setArmed] = react.useState(false)
      if (armed !== true) {
        return h(Btn, { tone: `danger`, disabled, title, onClick: () => setArmed(true) }, label)
      }
      return h(
        `span`,
        { className: `td-confirm` },
        h(`span`, { className: `td-confirm-text` }, confirm),
        h(Btn, { tone: `danger`, disabled, onClick: () => { setArmed(false); onConfirm() } }, label),
        h(Btn, { onClick: () => setArmed(false) }, t(`cancel`)),
      )
    }

    function Text({ value, onChange, placeholder, grow, onEnter }) {
      return h(`input`, {
        className: grow === false ? `td-input` : `td-input td-input--grow`,
        value,
        placeholder: placeholder ?? ``,
        onChange: (event) => onChange(event.target.value),
        onKeyDown: (event) => {
          if (event.key !== `Enter` || onEnter === undefined) return
          // Enter inside a <form> would submit it as well, running the same
          // mutation twice; the handler takes the keypress for itself.
          event.preventDefault()
          onEnter()
        },
      })
    }

    function RoleSelect({ value, onChange, t }) {
      return h(
        `select`,
        { className: `td-select`, value, onChange: (event) => onChange(event.target.value) },
        ROLES.map((role) => h(`option`, { key: role, value: role }, roleLabel(t, role))),
      )
    }

    /** The four kinds of subproject, named the way a person says them. */
    function KindSelect({ value, onChange, t }) {
      return h(
        `select`,
        { className: `td-select`, value, placeholder: t(`groupKind`), onChange: (event) => onChange(event.target.value) },
        GROUP_KINDS.filter((kind) => kind !== `other`).map((kind) => h(`option`, { key: kind, value: kind }, groupKindLabel(t, kind))),
      )
    }

    function MemberSelect({ value, onChange, members, t, placeholder }) {
      return h(
        `select`,
        { className: `td-select`, value, onChange: (event) => onChange(event.target.value) },
        h(`option`, { value: `` }, placeholder ?? t(`unowned`)),
        members.map((member) => h(`option`, { key: member.key ?? member.name, value: member.name }, member.name)),
      )
    }

    /**
     * A form is a titled card. Every create form in the panel — a team, a
     * project, a member, a group — uses this one shape: the title, then the
     * fields on their own row, then the pair of buttons under them. They used to
     * differ (one was a bare row with no title, another put the buttons beside
     * the fields), which made the text boxes jump from form to form.
     */
    function Form({ title, hint, onSubmit, children, t, busy, submitLabel, open, onToggle, canSubmit }) {
      const blocked = busy === true || canSubmit === false
      const submit = h(Btn, { onClick: onSubmit, disabled: blocked, tone: `primary` }, busy === true ? t(`working`) : submitLabel ?? t(`add`))
      const toggle = onToggle === undefined ? null : h(Btn, { onClick: onToggle }, t(`close`))
      const onFormSubmit = (event) => {
        event.preventDefault()
        if (blocked !== true) onSubmit()
      }
      if (open === false) {
        return h(`div`, { className: `td-row` }, h(Btn, { onClick: onToggle }, title))
      }
      return h(
        `form`,
        { className: `td-form`, onSubmit: onFormSubmit },
        h(`h3`, { className: `td-form-title` }, title),
        hint === undefined ? null : h(`p`, { className: `td-form-hint` }, hint),
        children,
        h(`div`, { className: `td-row td-form-actions` }, submit, toggle),
      )
    }

    function CreateTeam({ act, t, busy, onCreated, open, onToggle }) {
      const [goal, setGoal] = react.useState(``)
      const [name, setName] = react.useState(``)
      const [owner, setOwner] = react.useState(``)
      // The name is required: it is the label on every row, card and work order,
      // so a team is never created without one. The goal stays optional and can
      // be written on the board later.
      const trimmedName = name.trim()
      const named = trimmedName !== ``
      const submit = async () => {
        if (!named) return
        const result = await act({
          op: `createTeam`,
          goal: goal.trim(),
          name: trimmedName,
          owner: owner.trim() === `` ? undefined : owner.trim(),
        })
        if (result === undefined) return
        setGoal(``)
        setName(``)
        setOwner(``)
        if (typeof onCreated === `function`) onCreated(result)
      }
      return h(
        Form,
        {
          title: t(`createTeam`),
          hint: named ? undefined : t(`teamNameNeeded`),
          onSubmit: submit,
          t,
          busy,
          submitLabel: t(`create`),
          open,
          onToggle,
          canSubmit: named,
        },
        h(
          `div`,
          { className: `td-row td-form-fields` },
          h(Text, { value: goal, onChange: setGoal, placeholder: t(`teamGoal`), onEnter: submit }),
          h(Text, { value: name, onChange: setName, placeholder: t(`teamName`), onEnter: submit }),
          h(Text, { value: owner, onChange: setOwner, placeholder: t(`ownerName`), onEnter: submit }),
        ),
      )
    }

    /**
     * A subproject is one kind of work inside the requirement. Its kind picks
     * the lane, and its dependencies are the other groups it waits for — the
     * difference between "parallel" and "after".
     */
    function GroupForm({ team, project, act, t, busy, onCreated }) {
      const [open, setOpen] = react.useState(false)
      const [kind, setKind] = react.useState(`frontend`)
      const [name, setName] = react.useState(``)
      const [description, setDescription] = react.useState(``)
      const [deps, setDeps] = react.useState([])
      const siblings = project.groups ?? []
      const toggle = (id) => setDeps((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : current.concat([id])))
      const submit = async () => {
        const result = await act({
          op: `groupCreate`,
          teamId: team.id,
          project: project.id,
          kind,
          name: name.trim(),
          description: description.trim(),
          dependsOnGroups: deps,
        })
        if (result === undefined) return
        setName(``)
        setDescription(``)
        setDeps([])
        setOpen(false)
        if (typeof onCreated === `function`) onCreated(result.group ?? ``)
      }
      if (open === false) {
        return h(`div`, { className: `td-row` }, h(Btn, { onClick: () => setOpen(true) }, t(`newGroup`)))
      }
      return h(
        Form,
        { title: t(`newGroup`), hint: project.goal === `` ? undefined : project.goal, onSubmit: submit, t, busy, submitLabel: t(`add`), onToggle: () => setOpen(false) },
        h(
          `div`,
          { className: `td-row` },
          h(KindSelect, { value: kind, onChange: setKind, t }),
          h(Text, { value: name, onChange: setName, placeholder: t(`groupName`), onEnter: submit }),
        ),
        h(Text, { value: description, onChange: setDescription, placeholder: t(`groupGoal`), onEnter: submit }),
        h(
          `div`,
          { className: `td-row td-deps` },
          siblings.length === 0
            ? h(`span`, { className: `td-form-hint` }, t(`groupNoDeps`))
            : [
                h(`span`, { key: `label`, className: `td-meta` }, t(`groupDeps`)),
                ...siblings.map((group) => h(
                  Btn,
                  {
                    key: group.id,
                    tone: deps.includes(group.id) ? `primary` : undefined,
                    onClick: () => toggle(group.id),
                  },
                  groupTitle(t, group) === `` ? groupKindLabel(t, group.kind) : groupTitle(t, group),
                )),
              ],
        ),
      )
    }

    function JoinTeam({ act, t, busy, open, onToggle }) {
      const [hub, setHub] = react.useState(``)
      const [code, setCode] = react.useState(``)
      const [name, setName] = react.useState(``)
      const [role, setRole] = react.useState(`dev`)
      const submit = async () => {
        if (hub.trim() === `` || code.trim() === `` || name.trim() === ``) return
        const result = await act({
          op: `join`,
          hubUrl: hub.trim(),
          invite: code.trim().toUpperCase(),
          memberName: name.trim(),
          role,
        })
        if (result !== undefined) {
          setCode(``)
        }
      }
      return h(
        Form,
        { title: t(`joinTeam`), hint: t(`joinHint`), onSubmit: submit, t, busy, submitLabel: t(`join`), open, onToggle },
        h(
          `div`,
          { className: `td-row td-form-fields` },
          h(Text, { value: hub, onChange: setHub, placeholder: t(`hubUrl`), onEnter: submit }),
          h(Text, { value: code, onChange: setCode, placeholder: t(`inviteCode`), grow: false, onEnter: submit }),
          h(Text, { value: name, onChange: setName, placeholder: t(`memberName`), grow: false, onEnter: submit }),
          h(RoleSelect, { value: role, onChange: setRole, t }),
        ),
      )
    }

    function InviteForm({ team, act, t, busy }) {
      const [open, setOpen] = react.useState(false)
      const [role, setRole] = react.useState(`dev`)
      const [name, setName] = react.useState(``)
      const [note, setNote] = react.useState(``)
      const [issued, setIssued] = react.useState(null)
      const [copied, setCopied] = react.useState(false)

      const submit = async () => {
        if (name.trim() === ``) return
        const result = await act({ op: `invite`, teamId: team.id, role, memberName: name.trim(), note: note.trim() })
        if (result !== undefined) {
          setIssued(result)
          setCopied(false)
          setName(``)
          setNote(``)
        }
      }

      /**
       * Copy the block. The clipboard API is missing outside a secure context,
       * and the app is loaded from a custom scheme, so fall back to selecting
       * the text: a person can still press ⌘C on what is right in front of them.
       */
      const copy = () => {
        const text = issued?.block ?? ``
        if (text === ``) return
        const clipboard = typeof navigator === `undefined` ? undefined : navigator.clipboard
        if (clipboard !== undefined && typeof clipboard.writeText === `function`) {
          clipboard.writeText(text).then(() => setCopied(true)).catch(() => setCopied(false))
          return
        }
        const area = typeof document === `undefined` ? null : document.createElement(`textarea`)
        if (area === null) return
        area.value = text
        document.body.appendChild(area)
        area.select()
        try {
          document.execCommand(`copy`)
          setCopied(true)
        } catch {
          setCopied(false)
        }
        area.remove()
      }

      if (open === false && issued === null) {
        return h(
          `div`,
          { className: `td-row` },
          h(Btn, { onClick: () => setOpen(true), tone: `primary` }, t(`invite`)),
        )
      }

      if (issued === null) {
        // The same card as "new team" and "new project": title, one row of
        // fields, then the create/collapse pair under it.
        return h(
          Form,
          {
            title: t(`invite`),
            hint: t(`inviteHint`),
            onSubmit: submit,
            t,
            busy,
            submitLabel: t(`create`),
            onToggle: () => setOpen(false),
          },
          h(
            `div`,
            { className: `td-row td-form-fields` },
            h(Text, { value: name, onChange: setName, placeholder: t(`inviteName`), grow: false, onEnter: submit }),
            h(Text, { value: note, onChange: setNote, placeholder: t(`inviteNote`), onEnter: submit }),
            h(RoleSelect, { value: role, onChange: setRole, t }),
          ),
        )
      }
      return h(
        `div`,
        { className: `td-form` },
        h(`h3`, { className: `td-form-title` }, t(`invite`)),
        h(`p`, { className: `td-form-hint` }, t(`inviteHint`)),
        h(
          `div`,
          { className: `td-section` },
          h(`pre`, { className: `td-block` }, issued.block),
          h(
            `div`,
            { className: `td-row` },
            h(Btn, { onClick: copy, tone: `primary` }, copied ? t(`copied`) : t(`copy`)),
            h(`span`, { className: `td-form-hint` }, t(`expiresNote`)),
            h(`span`, { className: `td-spacer` }),
            h(Btn, { onClick: () => { setIssued(null); setOpen(false) } }, t(`close`)),
          ),
        ),
      )
    }

    function StaffForm({ team, act, t, busy }) {
      const [open, setOpen] = react.useState(false)
      const [role, setRole] = react.useState(`dev`)
      const [name, setName] = react.useState(``)
      const [note, setNote] = react.useState(``)
      const submit = async () => {
        if (name.trim() === ``) return
        const result = await act({ op: `staff`, teamId: team.id, role, memberName: name.trim(), note: note.trim() })
        if (result !== undefined) {
          setName(``)
          setNote(``)
          setOpen(false)
        }
      }
      if (open === false) {
        return h(`div`, { className: `td-row` }, h(Btn, { onClick: () => setOpen(true) }, t(`startMember`)))
      }
      return h(
        Form,
        { title: t(`startMember`), onSubmit: submit, t, busy, submitLabel: t(`create`), onToggle: () => setOpen(false) },
        h(
          `div`,
          { className: `td-row td-form-fields` },
          h(Text, { value: name, onChange: setName, placeholder: t(`memberName`), grow: false, onEnter: submit }),
          h(Text, { value: note, onChange: setNote, placeholder: t(`inviteNote`), onEnter: submit }),
          h(RoleSelect, { value: role, onChange: setRole, t }),
        ),
      )
    }

    function AddTask({ team, act, t, busy }) {
      const [open, setOpen] = react.useState(false)
      const [title, setTitle] = react.useState(``)
      const [acceptance, setAcceptance] = react.useState(``)
      const [scope, setScope] = react.useState(``)
      const [assignee, setAssignee] = react.useState(``)
      const [lane, setLane] = react.useState(`dev`)
      const submit = async () => {
        if (title.trim() === ``) return
        const result = await act({
          op: `taskCreate`,
          teamId: team.id,
          title: title.trim(),
          acceptance: acceptance.trim(),
          lane,
          scope: scope.trim() === `` ? undefined : scope.split(`,`).map((entry) => entry.trim()).filter((entry) => entry !== ``),
          assignee: assignee === `` ? undefined : assignee,
        })
        if (result !== undefined) {
          setTitle(``)
          setAcceptance(``)
          setScope(``)
        }
      }
      if (open === false) {
        return h(`div`, { className: `td-row` }, h(Btn, { onClick: () => setOpen(true), tone: `primary` }, t(`addTask`)))
      }
      return h(
        Form,
        { title: t(`addTask`), onSubmit: submit, t, busy, submitLabel: t(`add`), onToggle: () => setOpen(false) },
        h(
          `div`,
          { className: `td-row` },
          h(Text, { value: title, onChange: setTitle, placeholder: t(`taskTitle`), onEnter: submit }),
          h(RoleSelect, { value: lane, onChange: setLane, t }),
          h(MemberSelect, { value: assignee, onChange: setAssignee, members: team.members, t, placeholder: t(`laneRoutes`) }),
        ),
        h(Text, { value: acceptance, onChange: setAcceptance, placeholder: t(`taskAcceptance`), onEnter: submit }),
        h(Text, { value: scope, onChange: setScope, placeholder: t(`taskScope`), onEnter: submit }),
        // A saved brief shape is one press away: the title still has to be
        // typed, because that is the part that varies every time.
        (team.templates ?? []).length === 0
          ? null
          : h(
              `div`,
              { className: `td-row td-templates` },
              h(`span`, { className: `td-templates-label` }, t(`templateUse`)),
              (team.templates ?? []).map((template) => h(
                Btn,
                {
                  key: template.id,
                  disabled: busy,
                  title: template.acceptance === `` ? template.name : template.acceptance,
                  onClick: () => {
                    setLane(template.lane ?? lane)
                    if (template.acceptance !== ``) setAcceptance(template.acceptance)
                    if (Array.isArray(template.scope) && template.scope.length > 0) setScope(template.scope.join(', '))
                  },
                },
                template.name,
              )),
            ),
      )
    }

    function MemberCard({ member, team, act, t, busy, now, canManage }) {
      const [mode, setMode] = react.useState(null)
      const [draft, setDraft] = react.useState(readPref(`draft.member.${team.id}.${member.key}`, ``))
      react.useEffect(() => { writePref(`draft.member.${team.id}.${member.key}`, draft) }, [draft])
      const tone = member.status === `working` ? `working` : member.status === `idle` ? `idle` : `offline`
      const activeTask = member.tasks.find((task) => task.status === `claimed`) ?? member.tasks.find((task) => task.status === `open`)
      const held = (team.tasks ?? []).filter((task) => task.owner === member.name && task.status !== `done`).length

      const submit = async () => {
        if (draft.trim() === ``) return
        const request = mode === `ask`
          ? { op: `ask`, teamId: team.id, to: member.name, question: draft.trim() }
          : { op: `send`, teamId: team.id, to: member.name, message: draft.trim() }
        const result = await act(request)
        if (result !== undefined) {
          setDraft(``)
          setMode(null)
        }
      }

      const placeholder = mode === `ask`
        ? t(`questionPlaceholder`, { name: member.name })
        : t(`messagePlaceholder`, { name: member.name })

      return h(
        `div`,
        { className: `td-member` },
        h(
          `div`,
          { className: `td-member-head` },
          h(`span`, { className: `td-dot td-dot--${tone}`, title: statusLabel(t, member.status) }),
          h(`span`, { className: `td-name` }, member.name),
          h(`span`, { className: `td-badge td-badge--${member.role}` }, roleLabel(t, member.role)),
          h(
            `span`,
            { className: `td-badge` },
            member.remote ? t(`originRemote`) : member.origin === `staffed` ? t(`originStaffed`) : t(`originJoined`),
          ),
          h(`span`, { className: `td-status` }, statusLabel(t, member.status)),
        ),
        h(
          `div`,
          { className: `td-meta` },
          member.preset === null ? null : h(`span`, { className: `td-soft`, title: t(`seat`) }, member.preset),
          member.agentStatus === null ? null : h(`span`, { className: `td-soft` }, t(`agent`, { status: member.agentStatus })),
          member.inbox > 0 ? h(`span`, null, t(`inbox`, { count: member.inbox })) : null,
          held > 0 ? h(`span`, null, t(`load`, { count: held })) : null,
          member.sessionId === null ? null : h(`span`, { className: `td-soft` }, t(`session`, { id: shortId(member.sessionId) })),
          member.lastSeenAt === null ? null : h(`span`, { className: `td-soft` }, t(`seen`, { age: age(t, member.lastSeenAt, now) })),
        ),
        h(
          `div`,
          { className: `td-duty` },
          activeTask === undefined
            ? h(`span`, { className: `td-duty-id` }, t(`noTask`))
            : react.Children.toArray([
                h(`span`, { key: `title` }, activeTask.title),
                h(`span`, { key: `id`, className: `td-duty-id` }, `${activeTask.id} · ${t(`revision`, { revision: activeTask.revision })}`),
              ]),
        ),
        mode === null
          ? h(
              `div`,
              { className: `td-row` },
              h(Btn, { onClick: () => setMode(`message`), disabled: busy }, t(`message`)),
              h(Btn, { onClick: () => setMode(`ask`), disabled: busy }, t(`ask`)),
              h(`span`, { className: `td-spacer` }),
              canManage === false
                ? null
                : h(Danger, {
                    label: t(`dismiss`),
                    confirm: t(`confirmDismiss`, { name: member.name }),
                    t,
                    disabled: busy,
                    onConfirm: () => { void act({ op: `dismiss`, teamId: team.id, to: member.name }) },
                  }),
            )
          : h(
              `div`,
              { className: `td-row` },
              h(Text, { value: draft, onChange: setDraft, placeholder, onEnter: submit }),
              h(Btn, { onClick: submit, disabled: busy, tone: `primary` }, t(`send`)),
              h(Btn, { onClick: () => { setMode(null); setDraft(``) } }, t(`cancel`)),
            ),
      )
    }

    /**
     * One card, one task, every verb it allows. The chain is drawn where it is
     * enforced: the author submits, the tester verifies, the Lead accepts, and a
     * rejection names the gate it came from.
     */
    function TaskCard({ task, team, act, t, busy, mode, me, compact, now }) {
      // The verb a reader had open is part of where they were, so it comes back
      // with the card. A draft inside a panel that reopened as "nothing" would
      // be saved but unreachable.
      const [panel, setPanel] = react.useState(readPref(`panel.${task.id}`, null))
      react.useEffect(() => { writePref(`panel.${task.id}`, panel) }, [panel])
      // Drafts are the most expensive thing to lose in a reload: a reviewer
      // halfway through an acceptance note, or a member halfway through a
      // reply. They are kept per card, next to the view state.
      const [note, setNote] = react.useState(readPref(`draft.reply.${task.id}`, ``))
      const [talking, setTalking] = react.useState(false)
      const [draft, setDraft] = react.useState(readPref(`draft.message.${task.id}`, ``))
      const [to, setTo] = react.useState(task.owner ?? ``)
      const [attachLabel, setAttachLabel] = react.useState(``)
      const [attachUrl, setAttachUrl] = react.useState(``)
      react.useEffect(() => { writePref(`draft.reply.${task.id}`, note) }, [note])
      react.useEffect(() => { writePref(`draft.message.${task.id}`, draft) }, [draft])
      const members = team.members ?? []
      const mine = mode === `member` && me !== null && task.owner === me.name
      const hasTester = members.some((member) => isTester(member))
      // The tester verifies. The board owner only stands in when the team has no
      // tester seat, or when the task is the tester's own work.
      const canVerify = mode === `member`
        ? isTester(me) && !mine
        : !hasTester || task.lane === `tester`
      const canAccept = mode === `member` ? isLeader(me) && !mine : true
      const canReopen = mode === `host` ? true : isLeader(me) || isTester(me)
      const thread = task.thread ?? []
      // A task's discussion is where "why was this accepted" lives, which is
      // usually past the third reply. Show the tail by default so the card stays
      // short, and give the reader the rest instead of hiding it for good.
      const [allThread, setAllThread] = react.useState(false)
      const shownThread = allThread ? thread : thread.slice(-3)

      const fire = async (action, extra = {}) => {
        // `log` reads its number out of the same field the other panels use for
        // prose: "45" or "45m" is the effort, the rest is the note.
        const minutes = action === `log` ? Number(String(note).replace(/[^0-9.]/g, ``)) : undefined
        const request = {
          op: `taskUpdate`,
          taskId: task.id,
          action,
          expectedRevision: task.revision,
          note: note.trim() === `` ? undefined : note.trim(),
          ...(Number.isFinite(minutes) && minutes > 0 ? { minutes } : {}),
          ...extra,
        }
        const result = await act(request)
        if (result !== undefined) {
          setPanel(null)
          setNote(``)
        }
      }

      const say = async () => {
        if (draft.trim() === ``) return
        const target = to === `` ? (task.owner ?? `owner`) : to
        const result = await act({
          op: `send`,
          teamId: team.id,
          to: target,
          message: draft.trim(),
          taskId: task.id,
        })
        if (result !== undefined) {
          setDraft(``)
          setTalking(false)
        }
      }

      const actions = []
      if (mode === `member`) {
        // A person pressing "take it" is the confirmation the Host asks for when
        // a brief carries no scope or no acceptance check.
        // A person's approval is not a flag the agent can pass itself. The
        // Host refuses an unconfirmed claim anyway; the button also stops
        // pretending the work is takeable while the Inbox gate is open.
        const waitingOnHuman = task.needConfirm === true && task.confirmState !== `approved`
        if (task.status === `open` && (task.owner === null || task.owner === undefined || mine)) {
          actions.push(h(Btn, { key: `claim`, onClick: () => fire(`claim`, { confirm: true }), disabled: busy || waitingOnHuman }, t(`take`)))
        }
        if (task.status === `proposed` && mine) {
          actions.push(h(Btn, { key: `claim`, onClick: () => fire(`claim`, { confirm: true }), disabled: busy || waitingOnHuman, tone: `primary` }, t(`take`)))
          actions.push(h(Btn, { key: `counter`, onClick: () => setPanel(`counter`), disabled: busy }, t(`counter`)))
          actions.push(h(Btn, { key: `decline`, onClick: () => setPanel(`decline`), disabled: busy, tone: `danger` }, t(`decline`)))
        }
        if (task.status === `claimed` && mine) {
          actions.push(h(Btn, { key: `complete`, onClick: () => setPanel(`complete`), disabled: busy, tone: `primary` }, t(`complete`)))
          actions.push(h(Btn, { key: `release`, onClick: () => fire(`release`), disabled: busy }, t(`release`)))
        }
        if (task.status === `review` && canVerify) {
          actions.push(h(Btn, { key: `verify`, onClick: () => setPanel(`verify`), disabled: busy, tone: `primary` }, t(`verify`)))
        }
        if ((task.status === `review` || task.status === `verified`) && canAccept) {
          actions.push(h(Btn, { key: `accept`, onClick: () => setPanel(`accept`), disabled: busy, tone: `primary` }, t(`accept`)))
        }
        if ((task.status === `review` || task.status === `verified` || task.status === `done`) && canReopen) {
          actions.push(h(Btn, { key: `reopen`, onClick: () => setPanel(`reopen`), disabled: busy, tone: `danger` }, t(`reopen`)))
        }
        // Effort is the owner's own record of the work, so a member logs it on
        // its own card. Withdrawing is a decision about the plan: that one is
        // the Lead's, below.
        if (mine === true && task.status !== `done`) {
          actions.push(h(Btn, { key: `log`, onClick: () => setPanel(`log`), disabled: busy }, t(`logEffort`)))
        }
        actions.push(h(Btn, { key: `attach`, onClick: () => setPanel(`attach`), disabled: busy }, t(`attachAdd`)))
      } else {
        // Assigning is only meaningful while the task is still in someone's
        // hands: a submitted or verified task has to be reopened first, so the
        // select is not offered where the Host would refuse the change.
        if (task.status === `open` || task.status === `proposed` || task.status === `claimed`) {
          actions.push(
            h(
              MemberSelect,
              {
                key: `assign`,
                value: task.owner ?? ``,
                onChange: (value) => { void act({ op: `taskUpdate`, taskId: task.id, action: `assign`, assignee: value === `` ? null : value }) },
                members,
                t,
                placeholder: t(`unowned`),
              },
            ),
          )
        }
        if (task.status === `claimed`) {
          actions.push(h(Btn, { key: `complete`, onClick: () => setPanel(`complete`), disabled: busy }, t(`complete`)))
          actions.push(h(Btn, { key: `release`, onClick: () => fire(`release`), disabled: busy }, t(`release`)))
        }
        // A counter-proposal is answered with one click: adopting it is an
        // amend that carries the scope or the acceptance check the member asked
        // for, so the brief goes back out without anyone retyping it.
        if (task.proposal !== undefined && task.proposal !== null) {
          const proposed = task.proposal
          actions.push(h(Btn, {
            key: `adopt`,
            onClick: () => fire(`amend`, {
              ...(Array.isArray(proposed.scope) ? { scope: proposed.scope } : {}),
              ...(typeof proposed.acceptance === `string` && proposed.acceptance !== `` ? { acceptance: proposed.acceptance } : {}),
            }),
            disabled: busy,
            tone: `primary`,
          }, t(`adoptProposal`)))
        }
        if (task.status === `review` && canVerify) {
          actions.push(h(Btn, { key: `verify`, onClick: () => setPanel(`verify`), disabled: busy, tone: `primary` }, t(`verify`)))
        }
        if (task.status === `review` && !canVerify) {
          actions.push(h(`span`, { key: `wait`, className: `td-hint` }, t(`noVerify`)))
        }
        if (task.status === `verified`) {
          actions.push(h(Btn, { key: `accept`, onClick: () => setPanel(`accept`), disabled: busy, tone: `primary` }, t(`accept`)))
        }
        if (task.status === `review` || task.status === `verified` || task.status === `done`) {
          actions.push(h(Btn, { key: `reopen`, onClick: () => setPanel(`reopen`), disabled: busy, tone: `danger` }, t(`reopen`)))
        }
        // Setting work aside keeps its history: a card that was cancelled is a
        // fact about the plan, not clutter to delete.
        if (task.withdrawn !== null && task.withdrawn !== undefined) {
          actions.push(h(Btn, { key: `restore`, onClick: () => fire(`restore`), disabled: busy }, t(`restoreTask`)))
        } else if (task.status !== `done`) {
          actions.push(h(Btn, { key: `withdraw`, onClick: () => setPanel(`withdraw`), disabled: busy }, t(`withdrawTask`)))
        }
        if (task.status !== `done`) {
          actions.push(h(Btn, { key: `log`, onClick: () => setPanel(`log`), disabled: busy }, t(`logEffort`)))
        }
        actions.push(h(Btn, { key: `attach`, onClick: () => setPanel(`attach`), disabled: busy }, t(`attachAdd`)))
      }

      const confirmLabel = panel === `verify`
        ? t(`verify`)
        : panel === `accept`
          ? t(`accept`)
          : panel === `reopen`
            ? t(`reopen`)
            : panel === `counter`
              ? t(`counter`)
              : panel === `decline`
                ? t(`decline`)
                : panel === `attach`
                  ? t(`attachAdd`)
                  : panel === `log`
                  ? t(`logEffort`)
                  : panel === `withdraw`
                    ? t(`withdrawTask`)
                    : t(`complete`)
      const placeholder = panel === `log`
        ? t(`logMinutesHint`)
        : panel === `withdraw`
          ? t(`withdrawReason`)
          : panel === `verify`
        ? t(`verifyNote`)
        : panel === `accept`
          ? t(`acceptNote`)
          : panel === `counter`
            ? t(`counterNote`)
            : panel === `decline`
              ? t(`declineNote`)
              : t(`note`)

      const planChips = []
      if (task.priority !== undefined && task.priority !== null && task.priority !== `normal`) {
        planChips.push(h(`span`, { key: `pri`, className: `td-pri td-pri--${task.priority}` }, priorityLabel(t, task.priority)))
      }
      if (task.dueAt !== undefined && task.dueAt !== null) {
        planChips.push(h(
          `span`,
          { key: `due`, className: task.overdue === true ? `td-due td-due--late` : `td-due` },
          task.overdue === true
            ? t(`overdueBy`, { age: age(t, task.dueAt, now) })
            : t(`dueOn`, { date: dueLabel(task.dueAt) }),
        ))
      }
      if (task.estimateMinutes !== null && task.estimateMinutes !== undefined) {
        planChips.push(h(`span`, { key: `effort`, className: `td-soft` }, t(`effort`, { estimate: minutesLabel(task.estimateMinutes), worked: minutesLabel(task.workedMinutes ?? 0) })))
      }
      if (task.withdrawn !== null && task.withdrawn !== undefined) {
        planChips.push(h(`span`, { key: `wd`, className: `td-wd`, title: task.withdrawn.reason ?? `` }, t(`withdrawnBadge`)))
      }
      if (task.needConfirm === true) {
        const label = task.confirmState === `approved`
          ? t(`confirmApproved`, { by: task.confirmedBy ?? `?` })
          : task.confirmState === `rejected`
            ? t(`confirmRejected`)
            : task.confirmState === `expired`
              ? t(`confirmExpired`)
              : t(`confirmPending`)
        planChips.push(h(
          `span`,
          { key: `confirm`, className: `td-confirm td-confirm--${task.confirmState}`, title: task.confirmAnswer ?? `` },
          label,
        ))
      }

      return h(
        `div`,
        { className: compact === true ? `td-card td-card--compact` : `td-card` },
        compact === true
          ? null
          : h(
              `div`,
              { className: `td-card-head` },
              h(`span`, { className: `td-card-title` }, task.title),
              h(`span`, { className: `td-status td-status--${task.status}` }, taskStatusLabel(t, task.status)),
            ),
        compact === true || task.groupName === undefined || task.groupName === null
          ? null
          : h(
              `div`,
              { className: `td-card-group` },
              h(`span`, { className: `td-group-kind td-group-kind--${task.groupKind}` }, groupKindLabel(t, task.groupKind)),
              task.groupName === groupKindLabel(t, task.groupKind) ? null : h(`span`, null, task.groupName),
            ),
        // Planning facts are not "meta": the queue row is a compact card, and a
        // deadline or a priority that only appears in the full card is a fact the
        // person reading the queue never sees.
        planChips.length === 0 ? null : h(`div`, { className: `td-card-plan` }, planChips),
        task.parentId === null || task.parentId === undefined
          ? null
          : h(`div`, { className: `td-card-parent` }, t(`subtaskOf`, { title: task.parentTitle ?? task.parentId })),
        task.subtasks === undefined || task.subtasks.total === 0
          ? null
          : h(`div`, { className: `td-card-subtasks` }, t(`subtaskProgress`, { done: task.subtasks.done, total: task.subtasks.total })),
        // Evidence is not "meta" either: a link to the signed contract or the log
        // bundle belongs on the card the work is read from, compact or not.
        (task.attachments ?? []).length === 0
          ? null
          : h(
              `div`,
              { className: `td-card-attachments` },
              react.Children.toArray(
                (task.attachments ?? []).map((item) => h(
                  `a`,
                  {
                    key: item.id,
                    className: `td-card-attachment`,
                    href: /^https?:\/\//i.test(String(item.url ?? ``)) ? item.url : `#`,
                    target: `_blank`,
                    rel: `noreferrer noopener`,
                    title: item.url ?? ``,
                  },
                  item.label ?? item.url,
                )),
              ),
            ),
        compact === true
          ? null
          : h(
              `div`,
              { className: `td-card-meta` },
              h(`span`, null, task.owner === null || task.owner === undefined ? t(`unowned`) : t(`owner`, { owner: task.owner })),
              task.blockedBy === undefined || task.blockedBy.length === 0 ? null : h(`span`, null, t(`blocked`, { count: task.blockedBy.length })),
              h(`span`, { className: `td-soft`, title: t(`laneRoutes`) }, t(`lane`, { lane: roleLabel(t, task.lane ?? `dev`) })),
              h(`span`, { className: `td-soft` }, t(`revision`, { revision: task.revision })),
            ),
        task.detail === undefined || task.detail === ``
          ? null
          : h(`div`, { className: `td-card-detail` }, h(Markdown, { text: task.detail, className: `td-card-detail-md` })),
        Array.isArray(task.scope) && task.scope.length > 0
          ? h(
              `div`,
              { className: `td-card-scope` },
              h(`span`, { className: `td-card-scope-label` }, t(`scopeLabel`)),
              task.scope.map((entry) => h(`code`, { key: entry, className: `td-scope-chip` }, entry)),
            )
          : null,
        task.acceptance === undefined || task.acceptance === ``
          ? h(`div`, { className: `td-card-acceptance` }, t(`noAcceptance`))
          : h(`div`, { className: `td-card-acceptance` }, t(`acceptance`, { text: task.acceptance })),
        task.verifyNote === undefined || task.verifyNote === ``
          ? null
          : h(`div`, { className: `td-card-note td-card-note--verify` }, t(`verifyNoteShort`, { text: task.verifyNote })),
        // A card can be accepted while its delivery artifact failed to archive:
        // the quota was full, or the body was too large. That used to leave the
        // project silently short of a document, so the card says so.
        task.archiveError === undefined || task.archiveError === null || task.archiveError === ``
          ? null
          : h(`div`, { className: `td-card-note td-card-note--archive` }, t(`archiveFailed`, { reason: task.archiveError })),
        task.proposal === undefined || task.proposal === null
          ? null
          : h(
              `div`,
              { className: `td-card-note td-card-note--counter` },
              h(`div`, null, t(`proposal`, { who: task.proposal.by, text: task.proposal.reason })),
              task.proposal.scope === null || task.proposal.scope === undefined
                ? null
                : h(`div`, null, t(`proposalScope`, { list: task.proposal.scope.join(`, `) })),
              task.proposal.acceptance === null || task.proposal.acceptance === undefined
                ? null
                : h(`div`, null, t(`proposalAcceptance`, { text: task.proposal.acceptance })),
            ),
        task.intake === undefined || task.intake === null || task.intake.confirmed !== true
          ? null
          : h(`div`, { className: `td-card-note` }, t(`intakeConfirmed`)),
        thread.length === 0
          ? null
          : h(
              `div`,
              { className: `td-thread` },
              react.Children.toArray([
                ...shownThread.map((line, position) =>
                  h(`div`, { key: `${line.at}-${position}`, className: `td-thread-entry` },
                    h(`div`, { className: `td-thread-head` },
                      h(`span`, { className: `td-thread-from` }, line.from),
                      line.at === undefined || line.at === null
                        ? null
                        : h(`span`, { className: `td-thread-at` }, age(t, line.at, now)),
                    ),
                    h(Markdown, { text: line.text, className: `td-thread-text` }),
                  ),
                ),
                thread.length <= 3
                  ? null
                  : h(
                      `button`,
                      {
                        type: `button`,
                        className: `td-thread-more`,
                        onClick: () => setAllThread((value) => !value),
                      },
                      allThread ? t(`threadLess`) : t(`threadMore`, { count: thread.length }),
                    ),
              ]),
            ),
        panel === null
          ? actions.length === 0
            ? null
            : h(`div`, { className: `td-row td-card-actions` }, actions)
          : h(
              `div`,
              { className: `td-card-form` },
              panel === `attach`
                ? h(
                    `div`,
                    { className: `td-row` },
                    h(Text, { value: attachLabel, onChange: setAttachLabel, placeholder: t(`attachLabel`), grow: false }),
                    h(Text, { value: attachUrl, onChange: setAttachUrl, placeholder: t(`attachUrl`) }),
                  )
                : h(Text, { value: note, onChange: setNote, placeholder, onEnter: () => fire(panel) }),
              h(
                `div`,
                { className: `td-row` },
                h(
                  Btn,
                  {
                    onClick: () => {
                      if (panel === `attach`) {
                        void fire(`attach`, { label: attachLabel.trim(), url: attachUrl.trim() }).then(() => {
                          setAttachLabel(``)
                          setAttachUrl(``)
                        })
                        return
                      }
                      void fire(panel)
                    },
                    disabled: busy,
                    tone: panel === `reopen` ? `danger` : `primary`,
                  },
                  confirmLabel,
                ),
                h(Btn, { onClick: () => { setPanel(null); setNote(``); setAttachLabel(``); setAttachUrl(``) } }, t(`cancel`)),
              ),
            ),
        talking
          ? null
          : h(`div`, { className: `td-row td-card-actions` },
              h(Btn, { onClick: () => setTalking(true), disabled: busy }, t(`discuss`))),
        talking
          ? h(
              `div`,
              { className: `td-card-form` },
              h(
                `div`,
                { className: `td-row` },
                h(MemberSelect, { value: to, onChange: setTo, members, t, placeholder: t(`ownerPick`) }),
                h(Text, { value: draft, onChange: setDraft, placeholder: t(`taskMessagePlaceholder`), onEnter: say }),
              ),
              h(
                `div`,
                { className: `td-row` },
                h(Btn, { onClick: say, disabled: busy, tone: `primary` }, t(`send`)),
                h(Btn, { onClick: () => { setTalking(false); setDraft(``) } }, t(`cancel`)),
              ),
            )
          : null,
      )
    }

    function AskCard({ ask, act, t, busy }) {
      const [answer, setAnswer] = react.useState(``)
      const intake = ask.kind === `intake-confirm`
      const submit = async (value) => {
        const text = (value ?? answer).trim()
        if (text === ``) return
        const result = await act({ op: `answer`, askId: ask.id, answer: text })
        if (result !== undefined) setAnswer(``)
      }
      return h(
        `div`,
        { className: `td-ask` },
        h(`span`, { className: `td-ask-from` }, intake
          ? `${ask.from ?? `?`} → ${ask.to ?? `?`} · ${t(`intakeConfirm`)}`
          : `${ask.from ?? `?`} → ${ask.to ?? `?`}`),
        h(`span`, null, ask.question),
        h(
          `div`,
          { className: `td-row` },
          h(Text, { value: answer, onChange: setAnswer, placeholder: t(`answerPlaceholder`), onEnter: () => submit() }),
          intake
            ? h(
                `div`,
                { className: `td-row` },
                h(Btn, { onClick: () => submit(`approve`), disabled: busy, tone: `primary` }, t(`approveClaim`)),
                h(Btn, { onClick: () => submit(answer.trim() === `` ? `reject` : `reject: ${answer.trim()}`), disabled: busy }, t(`rejectBrief`)),
              )
            : h(Btn, { onClick: () => submit(), disabled: busy, tone: `primary` }, t(`answer`)),
        ),
      )
    }

    function Notices({ notices, teams, t, now }) {
      const teamName = (id) => (teams.find((team) => team.id === id) ?? {}).name ?? id
      return h(
        `section`,
        { className: `td-section` },
        h(
          `div`,
          { className: `td-section-head` },
          h(`h2`, { className: `td-section-title` }, t(`notices`)),
          h(`span`, { className: `td-section-count` }, String(notices.length)),
        ),
        notices.length === 0
          ? h(`div`, { className: `td-empty` }, t(`noNotices`))
          : h(
              `div`,
              { className: `td-notices` },
              react.Children.toArray(
                notices.map((notice) =>
                  h(
                    `div`,
                    { key: notice.id, className: `td-notice-item` },
                    h(
                      `span`,
                      { className: `td-notice-item-head` },
                      // What kind of report this is decides whether it needs an
                      // answer, an acknowledgement, or nothing: the feed used to
                      // flatten a decision, its answer and a status note into the
                      // same anonymous line.
                      notice.kind === `question` || notice.kind === `answer` || notice.kind === `notice`
                        ? h(`span`, { className: `td-notice-kind td-notice-kind--${notice.kind}` }, noticeKindLabel(t, notice.kind))
                        : null,
                      [teamName(notice.teamId), notice.from ?? null, age(t, notice.at, now)]
                        .filter((part) => part !== null && part !== ``)
                        .join(` · `),
                    ),
                    h(Markdown, { text: notice.text, className: `td-notice-text` }),
                  ),
                ),
              ),
            ),
      )
    }

    /** The header both modes share: what this DSH is, and how it refreshes. */
    /** The same rollup the Host computes, for a board that predates the field. */
    function rollup(tasks) {
      const count = (status) => tasks.filter((task) => task.status === status).length
      const total = tasks.length
      const done = count(`done`)
      return {
        total,
        done,
        open: count(`open`),
        proposed: count(`proposed`),
        claimed: count(`claimed`),
        review: count(`review`),
        verified: count(`verified`),
        blocked: tasks.filter((task) => task.status !== `done` && (task.blockedBy ?? []).length > 0).length,
        unassigned: tasks.filter((task) => task.status !== `done` && (task.owner === null || task.owner === undefined)).length,
        percent: total === 0 ? 0 : Math.round((done / total) * 100),
      }
    }

    /**
     * Finished over total, plus the two numbers that make a stalled project
     * obvious: work waiting on a dependency, and work waiting on a person.
     */
    function Metrics({ team, t }) {
      const stats = team.progress ?? rollup(team.tasks ?? [])
      const members = team.members ?? []
      const online = members.filter((member) => member.online === true).length
      const tile = (key, label, value, sub, tone) => h(
        `div`,
        { key, className: tone === undefined ? `td-metric` : `td-metric td-metric--${tone}` },
        h(`div`, { className: `k` }, label),
        h(`div`, { className: `v` }, String(value)),
        h(`div`, { className: `s` }, sub),
      )
      return h(
        `div`,
        { className: `td-metrics` },
        tile(`done`, t(`metricDone`), `${stats.percent}%`, t(`metricDoneSub`, { done: stats.done, total: stats.total }), stats.percent === 100 ? `ok` : undefined),
        tile(
          `review`,
          t(`metricReview`),
          (stats.review ?? 0) + (stats.verified ?? 0),
          t(`metricReviewSub`, { review: stats.review ?? 0, verified: stats.verified ?? 0 }),
          (stats.review ?? 0) + (stats.verified ?? 0) > 0 ? `warn` : undefined,
        ),
        tile(`blocked`, t(`metricBlocked`), stats.blocked ?? 0, t(`metricBlockedSub`), (stats.blocked ?? 0) > 0 ? `bad` : undefined),
        tile(`members`, t(`metricMembers`), members.length, t(`metricMembersSub`, { online }), `accent`),
      )
    }

    function Progress({ progress, tasks, t }) {
      const stats = progress ?? rollup(tasks ?? [])
      if (stats.total === 0) {
        return h(`p`, { className: `td-goal` }, t(`noTasksYet`))
      }
      const line = t(`progressLine`, { done: stats.done, total: stats.total, review: stats.review ?? 0, verified: stats.verified ?? 0, claimed: stats.claimed, proposed: stats.proposed ?? 0, open: stats.open })
      return h(
        `div`,
        { className: `td-progress`, title: line },
        h(
          `div`,
          { className: `td-progress-head` },
          h(`span`, { className: `td-progress-pct` }, `${stats.percent}%`),
          h(`span`, { className: `td-meta td-soft` }, line),
        ),
        h(
          `div`,
          { className: `td-progress-bar`, title: t(`progress`) },
          h(`div`, { className: `td-progress-fill`, style: { width: `${stats.percent}%` } }),
        ),
        stats.blocked === 0 && stats.unassigned === 0
          ? null
          : h(
              `div`,
              { className: `td-progress-flags` },
              stats.blocked > 0 ? h(`span`, { className: `td-flag td-flag--blocked` }, t(`progressBlocked`, { count: stats.blocked })) : null,
              stats.unassigned > 0 ? h(`span`, { className: `td-flag` }, t(`progressUnassigned`, { count: stats.unassigned })) : null,
            ),
      )
    }

    /** One snapshot timestamp, in milliseconds, or null when it is absent. */
    function parseIso(value) {
      if (typeof value !== `string`) return null
      const ms = Date.parse(value)
      return Number.isNaN(ms) ? null : ms
    }

    /**
     * A task's window: created → accepted. Work that is still open runs to
     * `now`, so a bar that stops short of the now marker is a task nobody has
     * touched, which is exactly what a stalled plan looks like.
     */
    function taskWindow(task, nowMs) {
      const start = parseIso(task.createdAt)
      if (start === null) return null
      const end = parseIso(task.acceptedAt) ?? (task.status === `done` ? parseIso(task.updatedAt) ?? start : nowMs)
      return { start, end: Math.max(start, end) }
    }

    /** A timestamp at the resolution the visible span deserves. */
    function clock(ms, spanMs) {
      const at = new Date(ms)
      const pad = (value) => String(value).padStart(2, `0`)
      if (spanMs > 36 * 3600 * 1000) return `${at.getMonth() + 1}/${at.getDate()}`
      if (spanMs < 10 * 60 * 1000) return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
      return `${pad(at.getHours())}:${pad(at.getMinutes())}`
    }

    const DAY_MS = 86400000
    /** Clock widths for a span under a day; day widths come from `dayStep`. */
    const TICK_STEPS = [5 * 60000, 15 * 60000, 30 * 60000, 3600000, 3 * 3600000, 6 * 3600000, 12 * 3600000]

    /** The first local midnight after `ms`, so a day tick sits where the date turns over. */
    function nextLocalMidnight(ms) {
      const at = new Date(ms)
      at.setHours(0, 0, 0, 0)
      if (at.getTime() <= ms) at.setDate(at.getDate() + 1)
      return at.getTime()
    }

    /**
     * The axis grid: one step width for every tick, on clock boundaries, close
     * enough that the span is readable. A width is chosen instead of patching a
     * thin axis with percentage guesses — a guess lands a few pixels from a real
     * tick and reads as the same date printed twice. A plan measured in days is
     * read day by day (a fortnight of dates scrolls rather than skipping every
     * other day), a longer one steps in days or weeks, and an hour-scale span in
     * clock times. Day ticks sit on local midnight — the epoch is UTC, which
     * here would put every date at 08:00 — and a week grid starts on a Monday.
     */
    function axisTicks(axisFrom, axisTo, span) {
      // A grid that carries more than a day and a half is read in dates; under
      // that, clock widths read a day's work in hours.
      const dayGrid = span >= 36 * 3600 * 1000
      const step = dayGrid ? dayStep(span / DAY_MS) : TICK_STEPS.find((candidate) => span / candidate <= 6) ?? TICK_STEPS[TICK_STEPS.length - 1]
      const limit = step === DAY_MS ? 15 : 7
      const ticks = []
      if (step >= DAY_MS) {
        const size = Math.round(step / DAY_MS)
        let cursor = nextLocalMidnight(axisFrom)
        if (size > 1) {
          const monday = new Date(cursor)
          monday.setDate(monday.getDate() + ((8 - monday.getDay()) % 7))
          cursor = monday.getTime()
        }
        while (cursor <= axisTo && ticks.length < limit) {
          ticks.push(cursor)
          const next = new Date(cursor)
          next.setDate(next.getDate() + size)
          cursor = next.getTime()
        }
        return { step, ticks }
      }
      for (let ms = Math.ceil(axisFrom / step) * step; ms <= axisTo && ticks.length < limit; ms += step) ticks.push(ms)
      return { step, ticks }
    }

    /** The day width a span deserves: two weeks are read date by date. */
    function dayStep(days) {
      if (days <= 14) return DAY_MS
      const width = [2, 3, 7].find((candidate) => days / candidate <= 6) ?? 7
      return width * DAY_MS
    }

    /**
     * A tick's text at the resolution its step deserves: a day grid names the
     * date, a clock grid over more than a day names the date and the hour (two
     * ticks a day apart would otherwise both read "08:00"), a clock grid inside
     * a day names the time, and a burst names the second.
     */
    function tickLabel(ms, step, span) {
      const at = new Date(ms)
      const pad = (value) => String(value).padStart(2, `0`)
      if (step >= DAY_MS) return `${at.getMonth() + 1}/${at.getDate()}`
      if (span >= DAY_MS) return `${at.getMonth() + 1}/${at.getDate()} ${pad(at.getHours())}:${pad(at.getMinutes())}`
      if (span < 10 * 60 * 1000) return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
      return `${pad(at.getHours())}:${pad(at.getMinutes())}`
    }

    function spanLabel(t, ms) {
      const minutes = Math.max(1, Math.round(ms / 60000))
      if (minutes < 60) return t(`ganttDurM`, { n: minutes })
      const hours = Math.round(minutes / 60)
      if (hours < 24) return t(`ganttDurH`, { n: hours })
      return t(`ganttDurD`, { n: Math.round(hours / 24) })
    }

    /**
     * The plan as time. Every task already carries `createdAt` and the stamp of
     * its last move, so the bars are read, never invented: a task with no
     * timestamp is left out instead of being drawn at a guessed position, and a
     * single task still renders because the axis is padded on both ends.
     */
    function Gantt({ rows, t, now, showTeam, onOpen }) {
      const nowMs = parseIso(now) ?? Date.now()
      const bars = rows
        .map((row) => ({ ...row, window: taskWindow(row.task, nowMs) }))
        .filter((row) => row.window !== null)
        .sort((left, right) => left.window.start - right.window.start || String(left.task.id).localeCompare(String(right.task.id)))

      const head = h(
        `div`,
        { className: `td-section-head` },
        h(`h2`, { className: `td-section-title` }, t(`gantt`)),
        h(`span`, { className: `td-section-count` }, String(bars.length)),
      )
      if (bars.length === 0) {
        return h(`section`, { className: `td-section` }, head, h(`div`, { className: `td-empty` }, t(`ganttEmpty`)))
      }

      const from = Math.min(...bars.map((row) => row.window.start))
      const to = Math.max(nowMs, ...bars.map((row) => row.window.end))
      const pad = Math.max((to - from) * 0.04, 30000)
      const axisFrom = from - pad
      const span = Math.max(to + pad - axisFrom, 60000)
      const at = (ms) => ((ms - axisFrom) / span) * 100
      const axisTo = axisFrom + span
      // Ticks land on round clock times rather than on fifths of an arbitrary
      // span, so a 2h46m window reads as 19:00, 20:00, 21:00 instead of 18:35.
      const { step, ticks } = axisTicks(axisFrom, axisTo, span)
      const statuses = bars
        .map((row) => row.task.status)
        .filter((status, index, all) => all.indexOf(status) === index)
      // Pin the date area to a readable width so ticks stay apart and the
      // detail pane scrolls sideways instead of compressing the whole span. The
      // slot follows the label: a date is narrower than a date with an hour.
      const slotPx = step >= DAY_MS ? 64 : span >= DAY_MS ? 88 : span < 10 * 60 * 1000 ? 76 : 56
      const timelinePx = Math.max(720, ticks.length * slotPx)
      const trackStyle = { width: `${timelinePx}px` }

      return h(
        `section`,
        { className: `td-section` },
        head,
        h(
          `div`,
          { className: `td-gantt` },
          h(
            `div`,
            { className: `td-gantt-scroll` },
            h(
              `div`,
              { className: `td-gantt-inner` },
              h(
                `div`,
                { className: `td-gantt-axis` },
                h(
                  `div`,
                  { className: `td-gantt-range`, title: `${clock(axisFrom, span)} → ${clock(axisTo, span)}` },
                  t(`ganttRange`, { from: clock(from, span), to: clock(to, span) }),
                ),
                h(
                  `div`,
                  { className: `td-gantt-ticks`, style: trackStyle },
                  ticks.map((ms) => {
                    const percent = at(ms)
                    const edge = percent < 1
                      ? ` td-gantt-tick--first`
                      : percent > 99
                        ? ` td-gantt-tick--last`
                        : ``
                    return h(
                      `span`,
                      { key: ms, className: `td-gantt-tick${edge}`, style: { left: `${percent}%` } },
                      tickLabel(ms, step, span),
                    )
                  }),
                ),
              ),
              bars.map(({ task, team, window }) => {
                const left = Math.min(99, Math.max(0, at(window.start)))
                const width = Math.min(100 - left, Math.max(0.8, at(window.end) - at(window.start)))
                const duration = spanLabel(t, window.end - window.start)
                const deps = (task.deps ?? []).length === 0 ? null : t(`ganttDeps`, { list: (task.deps ?? []).join(`, `) })
                const tip = [task.owner ?? t(`unowned`), duration, deps].filter((part) => part !== null).join(` · `)
                // A bar narrower than its own label would print a clipped word, so
                // the duration moves to the right of the bar instead of inside it.
                const inside = width >= 9
                return h(
                  `div`,
                  { key: task.id, className: `td-gantt-row` },
                  h(
                    `div`,
                    { className: `td-gantt-name`, title: `${task.title} · ${tip}` },
                    showTeam === true && team !== undefined ? h(`span`, { className: `td-gantt-team` }, team.name) : null,
                    h(`span`, { className: task.status === `done` ? `td-gantt-title td-gantt-title--done` : `td-gantt-title` }, task.title),
                    typeof task.lane === `string` ? h(`span`, { className: `td-badge td-badge--${task.lane}` }, roleLabel(t, task.lane)) : null,
                  ),
                  h(
                    `div`,
                    { className: `td-gantt-track`, style: trackStyle },
                    h(`div`, { className: `td-gantt-now`, style: { left: `${Math.min(100, at(nowMs))}%` }, title: t(`ganttNow`) }),
                    h(
                      onOpen === undefined ? `div` : `button`,
                      {
                        className: onOpen === undefined ? `td-bar td-bar--${task.status}` : `td-bar td-bar--${task.status} td-bar--pick`,
                        style: { left: `${left}%`, width: `${width}%` },
                        title: `${clock(window.start, span)} → ${clock(window.end, span)} · ${tip}`,
                        ...(onOpen === undefined
                          ? {}
                          : { type: `button`, onClick: () => onOpen(task.id), 'aria-label': task.title }),
                      },
                      inside ? h(`span`, null, duration) : null,
                    ),
                    inside
                      ? null
                      : h(
                          `span`,
                          { className: `td-bar-out`, style: { left: `${Math.min(94, left + width + 0.5)}%` } },
                          duration,
                        ),
                  ),
                )
              }),
            ),
          ),
          h(
            `div`,
            { className: `td-gantt-legend` },
            statuses.map((status) =>
              h(
                `span`,
                { key: status, className: `td-legend` },
                h(`i`, { className: `td-swatch td-swatch--${status}` }),
                taskStatusLabel(t, status),
              ),
            ),
            h(
              `span`,
              { className: `td-legend` },
              h(`i`, { className: `td-swatch td-swatch--now` }),
              t(`ganttNow`),
            ),
          ),
        ),
      )
    }

    function HostBar({ snapshot, at, busy, refresh, t }) {
      const host = snapshot.host ?? {}
      const url = host.mode === `hub` || host.mode === `member` ? host.url : t(`hubOff`)
      // The full host shape lives in a tooltip; the band only carries the one
      // line a person actually scans — live address, last read, and refresh.
      const detail = [
        host.mode === `hub` ? t(`host`) : null,
        host.port === null || host.port === undefined ? null : t(`port`, { port: host.port }),
        host.listen === null || host.listen === undefined ? null : t(`listen`, { listen: host.listen }),
        host.intervalMs > 0 ? t(`interval`, { seconds: Math.round(host.intervalMs / 1000) }) : t(`manual`),
        t(`autoRefresh`),
      ].filter((part) => part !== null).join(` · `)
      return h(
        `div`,
        { className: `td-head-right` },
        h(`span`, { className: `td-soft` }, t(`host`)),
        h(`i`, { className: `td-live-dot`, title: detail }),
        h(
          `span`,
          { className: host.mode === `hub` ? `td-pill td-pill--on` : `td-pill`, title: detail },
          url,
        ),
        host.port === null || host.port === undefined ? null : h(`span`, { className: `td-soft td-pill` }, t(`port`, { port: host.port })),
        host.listen === null || host.listen === undefined ? null : h(`span`, { className: `td-soft` }, t(`listen`, { listen: host.listen })),
        h(`span`, { className: `td-soft` }, host.intervalMs > 0 ? t(`interval`, { seconds: Math.round(host.intervalMs / 1000) }) : t(`manual`)),
        h(`span`, null, at === null ? `` : t(`updated`, { time: age(t, at, new Date().toISOString()) })),
        h(`span`, { className: `td-soft` }, t(`autoRefresh`)),
        h(Btn, { onClick: refresh, disabled: busy }, t(`refresh`)),
      )
    }

    /** A labelled select is the whole filter vocabulary of the queue. */
    function Filter({ label, value, onChange, options }) {
      return h(
        `label`,
        { className: `td-filter` },
        h(`span`, { className: `td-filter-label` }, label),
        h(
          `select`,
          { className: `td-select`, value, onChange: (event) => onChange(event.target.value) },
          react.Children.toArray(options.map((option) => h(`option`, { key: option.value, value: option.value }, option.label))),
        ),
      )
    }

    /** One tile, every dashboard: the same row of numbers, read the same way. */
    function Tile({ label, value, sub, tone }) {
      return h(
        `div`,
        { className: tone === undefined ? `td-metric` : `td-metric td-metric--${tone}` },
        h(`div`, { className: `k` }, label),
        h(`div`, { className: `v` }, String(value)),
        h(`div`, { className: `s` }, sub),
      )
    }

    /** Every task in scope, paired with the team that owns it. */
    /** One label per group kind, so the panel never prints the enum. */
    function groupKindLabel(t, kind) {
      if (kind === `clarify`) return t(`kindClarify`)
      if (kind === `frontend`) return t(`kindFrontend`)
      if (kind === `backend`) return t(`kindBackend`)
      if (kind === `test`) return t(`kindTest`)
      return t(`kindOther`)
    }

    /** A group whose name is just its kind would print the same word twice. */
    function groupTitle(t, group) {
      if (group === null || group === undefined) return ``
      if (group.name === undefined || group.name === null || group.name === ``) return ``
      return group.name === groupKindLabel(t, group.kind) ? `` : group.name
    }

    /**
     * Groups of one project, each with its own bar and the reason it is or is
     * not moving: "waiting on front end" is the dependency, "can run in
     * parallel" is the absence of one.
     */
    function GroupStrip({ project, t, onPickGroup }) {
      const groups = project.groups ?? []
      if (groups.length === 0) return null
      return h(
        `div`,
        { className: `td-groups` },
        react.Children.toArray(
          groups.map((group) => {
            const waiting = group.waitingOn ?? []
            return h(
              `button`,
              {
                key: group.id,
                type: `button`,
                className: `td-group`,
                title: group.description === `` ? group.name : group.description,
                onClick: () => (onPickGroup === undefined ? undefined : onPickGroup(group)),
              },
              h(
                `span`,
                { className: `td-group-top` },
                h(`span`, { className: `td-group-kind td-group-kind--${group.kind}` }, groupKindLabel(t, group.kind)),
                groupTitle(t, group) === `` ? null : h(`span`, { className: `td-group-name` }, groupTitle(t, group)),
              ),
              h(`span`, { className: `td-group-bar` }, h(`i`, { style: { width: `${group.percent}%` } })),
              h(
                `span`,
                { className: `td-group-foot` },
                h(`span`, null, t(`projectTasks`, { done: group.done, total: group.tasks })),
                h(
                  `span`,
                  { className: waiting.length > 0 ? `td-group-blocked` : `td-group-free` },
                  waiting.length > 0 ? t(`groupWaiting`, { list: waiting.map((entry) => entry.name).join(`, `) }) : t(`groupParallel`),
                ),
              ),
            )
          }),
        ),
      )
    }

    /** Icon: a tray with a down arrow — save this document to disk. */
    function DownloadIcon() {
      return h(
        `svg`,
        { width: 15, height: 15, viewBox: `0 0 16 16`, fill: `none`, 'aria-hidden': `true` },
        h(`path`, { d: `M8 2v8m0 0 3-3m-3 3L5 7`, stroke: `currentColor`, strokeWidth: 1.3, strokeLinecap: `round`, strokeLinejoin: `round` }),
        h(`path`, { d: `M2.5 11.5v1.2c0 .5.4.8.9.8h9.2c.5 0 .9-.3.9-.8v-1.2`, stroke: `currentColor`, strokeWidth: 1.3, strokeLinecap: `round` }),
      )
    }

    /**
     * The project's artifacts: every shared document as one row. The board
     * snapshot stays metadata-only; one click is the explicit act that fetches
     * the body through `docRead` and opens the reader, and the down-arrow saves
     * the same bytes to disk. Editing stays a member's job through desk_doc_put.
     */
    function DocPage({ docs, t, onOpen, onDownload, onOpenTask, onPublish }) {
      const rows = docs ?? []
      const groups = [
        { source: `task`, label: t(`artifactTask`) },
        { source: `user`, label: t(`artifactUser`) },
        { source: `program`, label: t(`artifactProgram`) },
      ]
      const row = (doc) =>
        h(
          `div`,
          { key: doc.path, className: `td-artifact-row` },
          h(
            `button`,
            {
              type: `button`,
              className: `td-artifact`,
              title: t(`artifactsOpen`),
              onClick: () => onOpen(doc),
            },
            h(`span`, { className: `td-artifact-name` }, doc.label ?? doc.path),
            doc.status === `draft` ? h(`span`, { className: `td-artifact-draft` }, t(`docDraft`)) : null,
            doc.taskId === undefined || doc.taskId === null
              ? null
              : h(`span`, { className: `td-artifact-meta` }, doc.taskId),
            h(`span`, { className: `td-artifact-meta` }, `r${doc.revision}`),
            h(`span`, { className: `td-artifact-meta` }, String(doc.sha256 ?? ``).slice(0, 8)),
            h(`span`, { className: `td-artifact-by` }, `${doc.bytes ?? 0} B · ${doc.updatedBy ?? ``}`),
          ),
          // The delivery and the card that produced it are one record seen from
          // two sides: either row opens the other.
          doc.taskId === undefined || doc.taskId === null || typeof onOpenTask !== `function`
            ? null
            : h(
                `button`,
                {
                  type: `button`,
                  className: `td-artifact-task`,
                  title: t(`artifactOpenTask`),
                  'data-tip': t(`artifactOpenTask`),
                  onClick: () => onOpenTask(doc.taskId),
                },
                t(`artifactOpenTask`),
              ),
          doc.status !== `draft` || typeof onPublish !== `function`
            ? null
            : h(
                `button`,
                {
                  type: `button`,
                  className: `td-artifact-publish`,
                  title: t(`docPublish`),
                  onClick: () => onPublish(doc),
                },
                t(`docPublish`),
              ),
          h(
            `button`,
            {
              type: `button`,
              className: `td-artifact-download`,
              title: t(`artifactsDownload`),
              'aria-label': t(`artifactsDownload`),
              'data-tip': t(`artifactsDownload`),
              onClick: () => onDownload(doc),
            },
            h(DownloadIcon),
          ),
        )
      return h(
        `section`,
        { className: `td-docs` },
        h(
          `div`,
          { className: `td-section-head` },
          h(`h3`, { className: `td-docs-title` }, t(`artifactsTitle`)),
          h(`span`, { className: `td-section-count` }, String(rows.length)),
        ),
        rows.length === 0
          ? h(`div`, { className: `td-empty` }, t(`docsEmpty`))
          : h(
              `div`,
              { className: `td-artifact-groups` },
              react.Children.toArray(
                groups.map((group) => {
                  const items = rows.filter((doc) => (doc.source ?? `user`) === group.source)
                  if (items.length === 0) return null
                  return h(
                    `div`,
                    { key: group.source, className: `td-artifact-group` },
                    h(`h4`, { className: `td-artifact-group-title` }, `${group.label} · ${items.length}`),
                    h(`div`, { className: `td-artifact-grid` }, react.Children.toArray(items.map(row))),
                  )
                }),
              ),
            ),
      )
    }

    /** Inline Markdown: **bold** and `code`, still only React text children. */
    function inlineMarkdown(text) {
      const source = String(text ?? ``)
      const parts = []
      // Links are matched before emphasis: a URL can contain `_` or `*`, and a
      // delivery note that references a Confluence page or a repository file has
      // to stay clickable instead of rendering as asterisks.
      const token = /(\[[^\]\n]+\]\([^)\s]+\)|~~[^~\n]+~~|\*\*[^*]+\*\*|\*[^*\n]+\*|(?<![\w])_[^_\n]+_(?![\w])|`[^`]+`)/g
      let cursor = 0
      let match
      let seq = 0
      while ((match = token.exec(source)) !== null) {
        if (match.index > cursor) parts.push(source.slice(cursor, match.index))
        const word = match[0]
        const key = `m${seq++}`
        if (word.startsWith(`[`)) {
          const split = word.indexOf(`](`)
          const label = word.slice(1, split)
          const href = word.slice(split + 2, -1)
          // Only a real navigation target becomes a link. Anything else stays
          // exactly as the author typed it, so `javascript:` cannot ride in.
          if (/^(https?:\/\/|mailto:)/i.test(href)) {
            parts.push(h(`a`, { key, className: `td-md-link`, href, target: `_blank`, rel: `noreferrer noopener` }, label))
          } else parts.push(word)
        } else if (word.startsWith(`~~`)) parts.push(h(`del`, { key, className: `td-md-del` }, word.slice(2, -2)))
        else if (word.startsWith(`**`)) parts.push(h(`strong`, { key }, word.slice(2, -2)))
        else if (word.startsWith('`')) parts.push(h(`code`, { key }, word.slice(1, -1)))
        else parts.push(h(`em`, { key }, word.slice(1, -1)))
        cursor = match.index + word.length
      }
      if (cursor < source.length) parts.push(source.slice(cursor))
      return parts.length === 1 ? parts[0] : parts
    }

    /**
     * One small Markdown-to-React renderer shared by documents, task replies
     * and member reports. Everything stays a React child, never HTML, so a
     * report cannot inject markup. Headings, grouped lists, quotes, fenced
     * code and paragraphs with hard line breaks all get their own spacing.
     */
    function Markdown({ text, className }) {
      const lines = String(text ?? ``).split(/\r?\n/)
      const out = []
      let fenced = false
      let paragraph = []
      let codeLines = []
      let list = null
      const flushParagraph = () => {
        if (paragraph.length === 0) return
        out.push(h(`p`, { key: `p${out.length}`, className: `td-md-p` }, inlineMarkdown(paragraph.join(`\n`))))
        paragraph = []
      }
      const flushList = () => {
        if (list === null) return
        const tag = list.ordered ? `ol` : `ul`
        out.push(h(tag, { key: `l${out.length}`, className: `td-md-list` },
          list.items.map((item, index) => h(`li`, { key: `i${index}` }, inlineMarkdown(item)))))
        list = null
      }
      const flush = () => { flushParagraph(); flushList() }
      for (const [index, line] of lines.entries()) {
        if (/^\s*```/.test(line)) {
          if (fenced) {
            out.push(h(`pre`, { key: `c${index}`, className: `td-md-code` }, h(`code`, null, codeLines.join(`\n`))))
            codeLines = []
          } else flush()
          fenced = !fenced
          continue
        }
        if (fenced) { codeLines.push(line); continue }
        const heading = /^(#{1,4})\s+(.*)$/.exec(line)
        if (heading !== null) {
          flush()
          const level = heading[1].length
          const tag = level === 1 ? `h4` : level === 2 ? `h5` : `h6`
          out.push(h(tag, { key: `h${index}`, className: `td-md-head` }, inlineMarkdown(heading[2])))
          continue
        }
        const bullet = /^\s*[-*]\s+(.*)$/.exec(line)
        const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line)
        if (bullet !== null || numbered !== null) {
          flushParagraph()
          const ordered = numbered !== null
          if (list === null || list.ordered !== ordered) { flushList(); list = { ordered, items: [] } }
          list.items.push((ordered ? numbered : bullet)[1])
          continue
        }
        if (/^\s*>\s?/.test(line)) {
          flush()
          out.push(h(`blockquote`, { key: `q${index}`, className: `td-md-quote` }, inlineMarkdown(line.replace(/^\s*>\s?/, ``))))
          continue
        }
        if (line.trim() === ``) { flush(); continue }
        // A sentence right after a list belongs after that list. Pushing it into
        // the paragraph buffer while the list was still open made the final
        // flush emit the paragraph first, so "steps, then the note about them"
        // read backwards.
        if (list !== null) flushList()
        paragraph.push(line)
      }
      flush()
      return h(`div`, { className: `td-md ${className ?? ``}` }, out)
    }

    /** The one document a person opened, with its version stamped on it. */
    function ArtifactReader({ artifact, t, onClose, onHistory, onRestore, onPublish }) {
      const doc = artifact.doc
      const versions = Array.isArray(artifact.history) ? artifact.history : null
      return h(
        `section`,
        { className: `td-artifact-reader` },
        h(
          `div`,
          { className: `td-artifact-head` },
          h(`h3`, { className: `td-artifact-title` }, doc?.label ?? artifact.path),
          doc === null
            ? null
            : h(`span`, { className: `td-artifact-kind` },
                doc.source === `task` ? t(`artifactTask`) : doc.source === `program` ? t(`artifactProgram`) : t(`artifactUser`)),
          doc !== null && doc.status === `draft`
            ? h(`span`, { className: `td-artifact-draft` }, t(`docDraft`))
            : null,
          doc === null
            ? null
            : h(`span`, { className: `td-artifact-meta` }, `${doc.path} · r${doc.revision} · ${String(doc.sha256 ?? ``).slice(0, 8)} · ${doc.bytes ?? 0} B · ${doc.updatedBy ?? ``}`),
          doc === null || typeof onHistory !== `function`
            ? null
            : h(`button`, {
                type: `button`,
                className: `td-artifact-versions`,
                onClick: () => onHistory(artifact),
              }, t(`docVersions`, { count: doc.versions ?? 1 })),
          doc !== null && doc.status === `draft` && typeof onPublish === `function`
            ? h(`button`, {
                type: `button`,
                className: `td-artifact-publish`,
                onClick: () => onPublish(artifact),
              }, t(`docPublish`))
            : null,
          h(`button`, {
            type: `button`, className: `td-artifact-close`,
            'aria-label': t(`closeArtifact`), title: t(`closeArtifact`),
            'data-tip': t(`closeArtifact`), onClick: onClose,
          }, `×`),
        ),
        versions === null || versions.length === 0
          ? null
          : h(
              `div`,
              { className: `td-artifact-history` },
              h(`div`, { className: `td-artifact-history-head` }, t(`docHistoryTitle`)),
              react.Children.toArray(
                versions.map((version) => h(
                  `div`,
                  { key: version.revision, className: `td-artifact-history-row` },
                  h(`span`, { className: `td-artifact-history-rev` }, `r${version.revision}`),
                  h(`span`, { className: `td-artifact-history-meta` }, `${String(version.sha256 ?? ``).slice(0, 8)} · ${version.bytes ?? 0} B · ${version.at === null ? `` : age(t, version.at, Date.now())} · ${version.by ?? ``}`),
                  h(`button`, {
                    type: `button`,
                    className: `td-artifact-restore`,
                    onClick: () => onRestore(artifact, version.revision),
                  }, t(`docRestore`)),
                )),
              ),
            ),
        artifact.status === `loading`
          ? h(`div`, { className: `td-empty` }, t(`artifactLoading`))
          : artifact.status === `error`
            ? h(`div`, { className: `td-error` }, t(`artifactLoadFailed`))
            : h(Markdown, { text: doc.body, className: `td-artifact-body` }),
      )
    }

    function taskRows(teams) {
      const rows = []
      for (const team of teams) {
        for (const task of team.tasks ?? []) rows.push({ team, task })
      }
      return rows
    }

    /** Coarse lifecycle state of a project, from its card statuses. */
    function projectState(project, gate) {
      const tasks = project.tasks ?? 0
      if (tasks === 0) return `empty`
      if ((project.percent ?? 0) >= 100) return `done`
      return gate > 0 ? `gate` : `active`
    }

    /**
     * The rows of the follow-up list: one per project (team is a tag on it),
     * plus one per team for work not yet folded into a project, plus a single
     * whole-workspace row. This is the only list the page has — the detail
     * pane below scopes itself to the row the person picked.
     */
    function followRows(teams, t) {
      const rows = []
      let total = 0
      for (const team of teams ?? []) {
        for (const project of team.projects ?? []) {
          const gate = (team.tasks ?? []).filter((task) =>
            task.projectId === project.id && (task.status === `review` || task.status === `verified`)).length
          rows.push({
            key: `${team.id}/${project.id}`, team, project,
            name: project.name, goal: project.goal,
            groups: (project.groups ?? []).length, tasks: project.tasks ?? 0,
            percent: project.percent ?? 0, gate, state: projectState(project, gate),
          })
          total += project.tasks ?? 0
        }
      }
      for (const team of teams ?? []) {
        const ids = new Set((team.projects ?? []).map((project) => project.id))
        const loose = (team.tasks ?? []).filter((task) => !task.projectId || !ids.has(task.projectId))
        const done = loose.filter((task) => task.status === `done`).length
        const percent = loose.length === 0 ? 0 : Math.round((done / loose.length) * 100)
        const gate = loose.filter((task) => task.status === `review` || task.status === `verified`).length
        rows.push({
          key: `${team.id}/`, team, project: null,
          name: team.name, goal: team.goal, groups: 0, tasks: loose.length, percent, gate,
          state: loose.length === 0 ? `empty` : percent >= 100 ? `done` : gate > 0 ? `gate` : `active`,
          isTeam: true,
        })
        total += loose.length
      }
      // The whole-workspace row used to be hard-coded to 0% / "active", so a
      // finished portfolio still read "0% · in progress" directly beside a
      // dashboard that said otherwise. It is a rollup like any other row now.
      const everyTask = (teams ?? []).flatMap((team) => team.tasks ?? [])
      const doneEvery = everyTask.filter((task) => task.status === `done`).length
      const gateEvery = everyTask.filter((task) => task.status === `review` || task.status === `verified`).length
      const percentEvery = everyTask.length === 0 ? 0 : Math.round((doneEvery / everyTask.length) * 100)
      return {
        rows, total,
        all: {
          key: `@all`, name: t(`workAll`), goal: t(`followAllHint`), groups: 0,
          tasks: everyTask.length,
          percent: percentEvery,
          gate: gateEvery,
          state: projectState({ tasks: everyTask.length, percent: percentEvery }, gateEvery),
          isAll: true,
        },
      }
    }

    /** The whole profile as four numbers, for the cross-project overview. */
    function FleetMetrics({ teams, t }) {
      const rows = taskRows(teams)
      const stats = rollup(rows.map((row) => row.task))
      const members = []
      for (const team of teams) {
        for (const member of team.members ?? []) members.push(member)
      }
      const online = members.filter((member) => member.online === true).length
      const gate = stats.review + stats.verified
      return h(
        `div`,
        { className: `td-metrics` },
        h(Tile, { key: `teams`, label: t(`kpiTeams`), value: teams.length, sub: t(`kpiTeamsSub`, { members: members.length, online }) }),
        h(Tile, { key: `tasks`, label: t(`kpiTasks`), value: stats.total, sub: t(`kpiTasksSub`, { open: stats.open, claimed: stats.claimed }) }),
        h(Tile, { key: `gate`, label: t(`kpiGate`), value: gate, sub: t(`kpiGateSub`, { review: stats.review, verified: stats.verified }), tone: gate > 0 ? `warn` : undefined }),
        h(Tile, { key: `done`, label: t(`metricDone`), value: `${stats.percent}%`, sub: t(`metricDoneSub`, { done: stats.done, total: stats.total }), tone: stats.percent === 100 ? `ok` : undefined }),
      )
    }

    /**
     * What is actually waiting on a person, in the order a project stalls:
     * the final gate, the verification gate, work sent back, a question, then
     * a holder who has gone offline. Every row is a door into the task.
     */
    /** The first meaningful line of a report, short enough for a queue row. */
    function firstLine(value) {
      const line = String(value ?? ``)
        .split(`\n`)
        .map((entry) => entry.trim())
        .find((entry) => entry !== ``)
      if (line === undefined) return ``
      return line.length > 90 ? `${line.slice(0, 90)}…` : line
    }

    /**
     * One queue of "what needs me", addressed to the reader.
     *
     * The page used to answer that question in three separate places: the
     * attention list (gates, blocked cards, offline owners), the inbox (asks)
     * and the notice feed (reports), each with its own cap and none of them
     * telling a person which one actually needed a decision. This builds the
     * short list: sign-off gates, questions addressed to me and overdue cards —
     * each with how long it has been waiting. News stays in the inbox.
     *
     * Who sees what is the seat's business: a dev is not shown the acceptance
     * gate, and a tester is shown the verification gate, because a queue full
     * of rows whose button fails is worse than a short one.
     */
    function decisionQueue({ teams, notices, t, now, viewer }) {
      const items = []
      const isMember = viewer?.mode === `member`
      const role = viewer?.role ?? `lead`
      const lane = viewer?.lane ?? role
      const canAccept = isMember !== true || role === `lead` || role === `pm`
      const canVerify = isMember !== true || role === `tester` || lane === `tester`
      const teamIds = new Set(teams.map((team) => team.id))
      for (const team of teams) {
        for (const task of team.tasks ?? []) {
          // A withdrawn card is not waiting on anyone.
          if (task.withdrawn !== null && task.withdrawn !== undefined) continue
          const at = task.updatedAt ?? task.createdAt
          const waited = t(`attentionStale`, { age: age(t, at, now) })
          // One card, one row. A late card that is also at a gate used to fill
          // two slots — "overdue" and "final sign-off" — so the same piece of
          // work asked to be looked at twice. The gate is the action; being late
          // is a fact about it, so it rides along in the same row.
          const late = task.overdue === true
          const lateText = late ? t(`overdueBy`, { age: age(t, task.dueAt, now) }) : null
          const withLate = (text) => [lateText, text].filter((part) => part !== null && part !== ``).join(` · `)
          if (task.status === `verified` && canAccept) {
            items.push({ key: `${team.id}:accept:${task.id}`, rank: late ? 0 : 0, tone: `accept`, kind: t(`attentionAccept`), title: task.title, sub: withLate(waited), at, late, team, task })
          } else if (task.status === `review` && canVerify) {
            items.push({ key: `${team.id}:verify:${task.id}`, rank: 1, tone: `verify`, kind: t(`attentionVerify`), title: task.title, sub: withLate(waited), at, late, team, task })
          } else if (late) {
            items.push({
              key: `${team.id}:overdue:${task.id}`,
              rank: 1,
              tone: `late`,
              kind: t(`attentionOverdue`),
              title: task.title,
              sub: lateText,
              at: task.dueAt,
              late: true,
              team,
              task,
            })
          }
        }
        for (const ask of team.asks ?? []) {
          items.push({ key: `${team.id}:ask:${ask.id}`, rank: 3, tone: `ask`, kind: t(`attentionAsk`), title: ask.question, sub: ask.from ?? ``, at: ask.createdAt, team, ask })
        }
        // Offline owners and blocked cards are news, not decisions: the risk
        // view reports them, and they no longer take a slot in this queue.
      }
      // Only a question belongs in this queue. Answers and status updates stay
      // in the inbox, which already renders the whole feed.
      for (const notice of notices ?? []) {
        if (teamIds.has(notice.teamId) !== true) continue
        if (notice.level !== `action` && notice.kind !== `question`) continue
        // A question reaches the console twice: once as the ask the Lead can
        // answer, once as the notice that announced it. The ask is the record
        // with the answer box, so the echo is dropped here rather than shown as
        // a second row for the same decision.
        if (notice.kind === `question`) continue
        const team = teams.find((entry) => entry.id === notice.teamId)
        if (team === undefined) continue
        items.push({
          key: `notice:${notice.id}`,
          rank: 3,
          tone: `ask`,
          kind: noticeKindLabel(t, notice.kind ?? `notice`),
          title: firstLine(notice.text),
          sub: [notice.from ?? `board`, age(t, notice.at, now)].filter((part) => part !== ``).join(` · `),
          at: notice.at,
          team,
          notice,
        })
      }
      // Inside one rank the longest-waiting item leads: this queue is about how
      // long a decision has been stuck, not about which arrived last.
      return items.sort((left, right) => left.rank - right.rank
        || String(left.at ?? ``).localeCompare(String(right.at ?? ``)))
    }

    function Attention({ items, t, limit, onOpen, onInbox }) {
      // A cap keeps the section small, but it must not hide work: the reader can
      // open the rest in place, and the control says how much is left.
      const cap = limit === undefined ? items.length : limit
      const [expanded, setExpanded] = react.useState(false)
      const shown = expanded ? items : items.slice(0, cap)
      const hidden = Math.max(0, items.length - shown.length)
      const more = hidden > 0
        ? h(
            `button`,
            {
              type: `button`,
              className: `td-attn-more`,
              onClick: () => setExpanded(true),
            },
            t(`attentionMore`, { count: hidden }),
          )
        : expanded && items.length > cap
          ? h(`button`, { type: `button`, className: `td-attn-more`, onClick: () => setExpanded(false) }, t(`attentionLess`))
          : null
      return h(
        `section`,
        { className: `td-section` },
        h(
          `div`,
          { className: `td-section-head` },
          h(`h2`, { className: `td-section-title` }, t(`attention`)),
          h(`span`, { className: `td-section-count` }, t(`attentionCount`, { count: items.length })),
        ),
        items.length === 0
          ? h(`div`, { className: `td-empty` }, t(`attentionNone`))
          : h(
              `div`,
              { className: `td-attn` },
              react.Children.toArray(
                shown.map((item) =>
                  h(
                    `button`,
                    {
                      key: item.key,
                      type: `button`,
                      className: `td-attn-row`,
                      onClick: () => {
                        if (item.task === undefined) onInbox(item.team.id)
                        else onOpen(item.team.id, item.task.id)
                      },
                    },
                    h(`span`, { className: `td-attn-kind td-attn-kind--${item.tone}` }, item.kind),
                    // A late card shows both facts in one row: what it is waiting
                    // for, and that it is late. Rendered only when true, so the
                    // row keeps its shape when it is not.
                    ...item.late === true && item.tone !== `late`
                      ? [h(`span`, { key: `late`, className: `td-attn-kind td-attn-kind--late` }, t(`attentionOverdue`))]
                      : [],
                    h(
                      `span`,
                      { className: `td-attn-main` },
                      h(`span`, { className: `td-attn-title` }, item.title),
                      item.sub === `` || item.sub === undefined ? null : h(`span`, { className: `td-attn-sub` }, item.sub),
                    ),
                    h(`span`, { className: `td-attn-team` }, item.team.name),
                    h(`span`, { className: `td-attn-go` }, t(`openTask`)),
                  ),
                ),
              ),
              more,
            ),
      )
    }

    /** One card per project, so twelve requirements read as twelve rows, not twelve tabs. */
    function TeamCards({ teams, t, onPick }) {
      return h(
        `section`,
        { className: `td-section` },
        h(
          `div`,
          { className: `td-section-head` },
          h(`h2`, { className: `td-section-title` }, t(`teamsProgress`)),
          h(`span`, { className: `td-section-count` }, String(teams.length)),
        ),
        h(
          `div`,
          { className: `td-teamgrid` },
          react.Children.toArray(
            teams.map((team) => {
              const stats = team.progress ?? rollup(team.tasks ?? [])
              const members = team.members ?? []
              const online = members.filter((member) => member.online === true).length
              const gate = (stats.review ?? 0) + (stats.verified ?? 0)
              return h(
                `button`,
                { key: team.id, type: `button`, className: `td-teamcard`, onClick: () => onPick(team.id) },
                h(
                  `span`,
                  { className: `td-teamcard-head` },
                  h(`span`, { className: `td-teamcard-name` }, team.name),
                  h(`span`, { className: `td-teamcard-pct` }, `${stats.percent}%`),
                ),
                h(`span`, { className: `td-teamcard-goal` }, team.goal),
                h(`span`, { className: `td-progress-bar` }, h(`span`, { className: `td-progress-fill`, style: { width: `${stats.percent}%` } })),
                h(
                  `span`,
                  { className: `td-teamcard-foot` },
                  h(`span`, null, t(`teamScore`, { done: stats.done, total: stats.total })),
                  h(`span`, null, t(`teamOnline`, { online, total: members.length })),
                  gate > 0 ? h(`span`, { className: `td-flag td-flag--gate` }, t(`colReview`)) : null,
                ),
              )
            }),
          ),
        ),
      )
    }

    /** The tail of the work, newest first: what moved while nobody was looking. */
    function RecentTasks({ rows, t, now, onOpen, limit }) {
      const sorted = rows
        .slice()
        .sort((left, right) => (parseIso(right.task.updatedAt ?? right.task.createdAt) ?? 0) - (parseIso(left.task.updatedAt ?? left.task.createdAt) ?? 0))
        .slice(0, limit ?? 6)
      return h(
        `section`,
        { className: `td-section` },
        h(
          `div`,
          { className: `td-section-head` },
          h(`h2`, { className: `td-section-title` }, t(`recent`)),
          h(`span`, { className: `td-section-count` }, String(rows.length)),
        ),
        rows.length === 0
          ? h(`div`, { className: `td-empty` }, t(`recentNone`))
          : h(
              `div`,
              { className: `td-recent` },
              react.Children.toArray(
                sorted.map((row) =>
                  h(
                    `button`,
                    { key: row.task.id, type: `button`, className: `td-recent-row`, onClick: () => onOpen(row.team.id, row.task.id) },
                    h(`span`, { className: `td-status td-status--${row.task.status}` }, taskStatusLabel(t, row.task.status)),
                    h(`span`, { className: `td-recent-title` }, row.task.title),
                    h(`span`, { className: `td-recent-team` }, row.team.name),
                    h(`span`, { className: `td-recent-age` }, age(t, row.task.updatedAt ?? row.task.createdAt, now)),
                  ),
                ),
              ),
            ),
      )
    }

    /**
     * The dashboard. In "all teams" it is the whole profile at a glance; with a
     * team selected it is that project's own front page. Both answer the same
     * three questions in the same order: how far along, what needs me, what
     * moved last.
     */
    function Overview({ teams, scope, mode, me, t, now, desk, onOpen, onPick, onInbox, notices }) {
      const scoped = scope === null ? teams : [scope]
      const rows = taskRows(scoped)
      const mine = mode === `member` ? rows.filter((row) => row.task.owner === me?.name) : []
      const members = scope === null ? [] : scope.members ?? []
      return react.Children.toArray([
        scope === null
          ? h(FleetMetrics, { key: `metrics`, teams, t })
          : h(Metrics, { key: `metrics`, team: scope, t }),
        mode === `member`
          ? h(
              `section`,
              { key: `mine`, className: `td-section` },
              h(
                `div`,
                { className: `td-section-head` },
                h(`h2`, { className: `td-section-title` }, t(`myWork`)),
                h(`span`, { className: `td-section-count` }, String(mine.length)),
              ),
              mine.length === 0
                ? h(`div`, { className: `td-empty` }, t(`myWorkEmpty`))
                : h(
                    `div`,
                    { className: `td-mine` },
                    react.Children.toArray(
                      mine.map((row) => h(TaskCard, { key: row.task.id, task: row.task, team: row.team, act: desk.act, t, busy: desk.busy, mode, me, now })),
                    ),
                  ),
            )
          : null,
        (() => {
          // The risk view answers the other half of "what is going wrong": not
          // what needs my decision, but what is stuck and who is holding it up.
          // `scoped` is already the array of teams this view covers.
          const risky = taskRows(scoped)
            .filter((row) => (row.task.withdrawn === null || row.task.withdrawn === undefined)
              && (row.task.blocked === true || row.task.overdue === true))
            .sort((left, right) => {
              const late = (right.task.overdue === true ? 1 : 0) - (left.task.overdue === true ? 1 : 0)
              if (late !== 0) return late
              // Longest blocked first: the number that matters is how long it has
              // been stuck, and the oldest one is the one to fix.
              return String(left.task.blockedSince ?? ``).localeCompare(String(right.task.blockedSince ?? ``))
            })
          if (risky.length === 0) return null
          return h(
            `section`,
            { key: `risk`, className: `td-section` },
            h(
              `div`,
              { className: `td-section-head` },
              h(`h2`, { className: `td-section-title` }, t(`riskTitle`)),
              h(`span`, { className: `td-section-count` }, t(`attentionCount`, { count: risky.length })),
            ),
            h(
              `div`,
              { className: `td-attn` },
              react.Children.toArray(
                risky.map((row) => {
                  const waiting = (row.task.blockedBy ?? []).length
                  const downstream = (row.task.blocks ?? []).length
                  const parts = [
                    row.task.overdue === true ? t(`overdueBy`, { age: age(t, row.task.dueAt, now) }) : null,
                    waiting === 0 ? null : t(`riskWait`, { count: waiting }),
                    downstream === 0 ? null : t(`riskBlocks`, { count: downstream }),
                    row.task.blockedSince === null || row.task.blockedSince === undefined
                      ? null
                      : t(`riskStuck`, { age: age(t, row.task.blockedSince, now) }),
                    row.task.owner === null || row.task.owner === undefined ? t(`unowned`) : row.task.owner,
                  ].filter((part) => part !== null && part !== ``)
                  return h(
                    `button`,
                    {
                      key: row.task.id,
                      type: `button`,
                      className: `td-attn-row`,
                      onClick: () => onOpen(row.team.id, row.task.id),
                    },
                    h(
                      `span`,
                      { className: row.task.overdue === true ? `td-attn-kind td-attn-kind--late` : `td-attn-kind td-attn-kind--blocked` },
                      row.task.overdue === true ? t(`alreadyLate`) : t(`alreadyBlocked`),
                    ),
                    h(
                      `span`,
                      { className: `td-attn-main` },
                      h(`span`, { className: `td-attn-title` }, row.task.title),
                      h(`span`, { className: `td-attn-sub` }, parts.join(` · `)),
                    ),
                    h(`span`, { className: `td-attn-team` }, row.team.name),
                    h(`span`, { className: `td-attn-go` }, t(`openTask`)),
                  )
                }),
              ),
            ),
          )
        })(),
        h(Attention, {
          key: `attention`,
          items: decisionQueue({
            teams: scoped,
            notices,
            t,
            now,
            viewer: { mode, role: me?.role, lane: me?.lane },
          }),
          t,
          limit: 10,
          onOpen,
          onInbox,
        }),
        scope === null ? h(TeamCards, { key: `teams`, teams, t, onPick }) : null,
        // Roster changes used to be invisible: who invited, joined, left or was
        // removed only existed in the hub log. The snapshot now carries a short
        // trail per team, and the overview shows the newest of it.
        (() => {
          const events = scoped
            .flatMap((team) => (team.events ?? []).map((event) => ({ ...event, teamName: team.name, teamId: team.id })))
            .sort((left, right) => String(right.at).localeCompare(String(left.at)))
            .slice(0, 6)
          if (events.length === 0) return null
          return h(
            `section`,
            { key: `activity`, className: `td-section` },
            h(
              `div`,
              { className: `td-section-head` },
              h(`h2`, { className: `td-section-title` }, t(`activity`)),
            ),
            h(
              `div`,
              { className: `td-activity` },
              react.Children.toArray(
                events.map((event, index) =>
                  h(
                    `div`,
                    { key: `${event.teamId}:${event.at}:${index}`, className: `td-activity-row` },
                    h(`span`, { className: `td-activity-kind td-activity-kind--${event.kind}` }, eventKindLabel(t, event.kind)),
                    h(`span`, { className: `td-activity-detail` }, `${event.actor} ${event.detail}`),
                    h(`span`, { className: `td-activity-at` }, age(t, event.at, now)),
                  ),
                ),
              ),
            ),
          )
        })(),
        scope === null
          ? null
          : h(
              `section`,
              { key: `crew`, className: `td-section` },
              h(
                `div`,
                { className: `td-section-head` },
                h(`h2`, { className: `td-section-title` }, t(`crew`)),
                h(`span`, { className: `td-section-count` }, String(members.length)),
              ),
              members.length === 0
                ? h(`div`, { className: `td-empty` }, t(`noMembers`))
                : h(
                    `div`,
                    { className: `td-crew` },
                    react.Children.toArray(
                      members.map((member) =>
                        h(
                          `span`,
                          { key: member.key, className: `td-crew-chip`, title: statusLabel(t, member.status) },
                          h(`i`, { className: `td-dot td-dot--${member.status === `working` ? `working` : member.status === `idle` ? `idle` : `offline`}` }),
                          member.name,
                          h(`span`, { className: `td-crew-role` }, roleLabel(t, member.role)),
                        ),
                      ),
                    ),
                  ),
            ),
        h(RecentTasks, { key: `recent`, rows, t, now, onOpen, limit: 6 }),
      ])
    }

    /**
     * The queue. One table across every project (or the selected one), with
     * every filter local to the page and a row that opens into the board's own
     * card — so a task cannot be closed here that the board would refuse.
     */
    function TasksView({ teams, scope, projects, mode, me, t, desk, now, openId, setOpenId, flash }) {
      const savedFilters = readPref(`tasks.filters`, {})
      const [query, setQuery] = react.useState(typeof savedFilters.query === `string` ? savedFilters.query : ``)
      const [status, setStatus] = react.useState(typeof savedFilters.status === `string` ? savedFilters.status : ``)
      const [lane, setLane] = react.useState(typeof savedFilters.lane === `string` ? savedFilters.lane : ``)
      const [owner, setOwner] = react.useState(typeof savedFilters.owner === `string` ? savedFilters.owner : ``)
      const [sort, setSort] = react.useState(typeof savedFilters.sort === `string` ? savedFilters.sort : `updated`)
      // Blocked is not a status: a card keeps its status while it waits on
      // another card, so it needs its own switch instead of a status filter.
      const [blockedOnly, setBlockedOnly] = react.useState(savedFilters.blockedOnly === true)
      react.useEffect(() => {
        writePref(`tasks.filters`, { query, status, lane, owner, sort, blockedOnly })
      }, [query, status, lane, owner, sort, blockedOnly])
      const rows = taskRows(scope === null ? teams : [scope])
      const { busy } = desk

      const owners = rows
        .map((row) => row.task.owner)
        .filter((name, position, all) => typeof name === `string` && all.indexOf(name) === position)
        .sort()
      const needle = query.trim().toLowerCase()
      const filtered = status !== `` || lane !== `` || owner !== `` || needle !== `` || blockedOnly

      const shown = rows.filter((row) => {
        if (blockedOnly && row.task.blocked !== true) return false
        if (status !== `` && row.task.status !== status) return false
        if (lane !== `` && (row.task.lane ?? `dev`) !== lane) return false
        if (owner === `__none__`) {
          if (row.task.owner !== null && row.task.owner !== undefined) return false
        } else if (owner !== `` && row.task.owner !== owner) {
          return false
        }
        if (needle === ``) return true
        return [row.task.title, row.task.acceptance, row.task.owner, row.team.name, row.task.id]
          .filter((value) => typeof value === `string`)
          .some((value) => value.toLowerCase().includes(needle))
      })

      const stamp = (iso) => parseIso(iso) ?? 0
      shown.sort((left, right) => {
        if (sort === `created`) return stamp(right.task.createdAt) - stamp(left.task.createdAt)
        if (sort === `status`) {
          return (STATUS_RANK[left.task.status] ?? 9) - (STATUS_RANK[right.task.status] ?? 9)
            || stamp(right.task.updatedAt) - stamp(left.task.updatedAt)
        }
        return stamp(right.task.updatedAt) - stamp(left.task.updatedAt) || stamp(right.task.createdAt) - stamp(left.task.createdAt)
      })

      const head = scope === null ? t(`tcTasks`) : scope.projectName === undefined ? scope.name : scope.projectName

      // Group the queue the way the plan is shaped: project, then group, then
      // the cards. A team that never used projects gets one flat list, exactly
      // as before — the headers only appear when there is a tree to show.
      const grouped = (projects ?? []).filter((project) => (project.groups ?? []).length > 0)
      const blocks = []
      const placed = new Set()
      for (const project of grouped) {
        const own = shown.filter((row) => row.task.projectId === project.id)
        for (const group of project.groups ?? []) {
          const inGroup = own.filter((row) => row.task.groupId === group.id)
          if (inGroup.length === 0) continue
          blocks.push({ key: `${project.id}:${group.id}`, project, group, rows: inGroup })
          for (const row of inGroup) placed.add(row)
        }
        const loose = own.filter((row) => row.task.groupId === null || row.task.groupId === undefined)
        if (loose.length > 0) {
          blocks.push({ key: `${project.id}:none`, project, group: null, rows: loose })
          for (const row of loose) placed.add(row)
        }
      }
      const rest = shown.filter((row) => !placed.has(row))
      if (rest.length > 0) blocks.push({ key: `__rest`, project: null, group: null, rows: rest })
      const display = []
      if (blocks.length > 0) {
        for (const block of blocks) {
          display.push({ kind: `head`, key: `head:${block.key}`, block })
          for (const row of block.rows) display.push({ kind: `row`, key: row.task.id, row })
        }
      } else {
        for (const row of shown) display.push({ kind: `row`, key: row.task.id, row })
      }

      // The create and dispatch verbs used to live on the board toolbar. With
      // the board gone they sit here, on the queue where a person actually
      // reads and moves work — one compact row, not a column of its own.
      const tools = mode === `host` && scope !== null && scope.id !== undefined
        ? h(
            `div`,
            { className: `td-tasktools` },
            h(AddTask, { team: scope, act: desk.act, t, busy }),
            h(
              Btn,
              {
                disabled: busy,
                onClick: async () => {
                  const result = await desk.act({ op: `dispatch`, teamId: scope.id })
                  if (result !== undefined && typeof flash === `function`) flash(t(`dispatchResult`, { queued: result.queued, delivered: result.delivered }))
                },
              },
              t(`dispatchNow`),
            ),
          )
        : null

      return h(
        `section`,
        { className: `td-section td-section--flush` },
        h(
          `div`,
          { className: `td-section-head` },
          h(`h2`, { className: `td-section-title` }, head),
          h(`span`, { className: `td-section-count` }, t(`tcCount`, { shown: shown.length, total: rows.length })),
          h(`span`, { className: `td-spacer` }),
          tools === null ? null : tools,
        ),
        h(
          `div`,
          { className: `td-filters` },
          h(Text, { value: query, onChange: setQuery, placeholder: t(`tcSearch`) }),
          h(
            `div`,
            { className: `td-filters-right` },
            h(
              Btn,
              {
                onClick: () => setBlockedOnly((value) => !value),
                tone: blockedOnly ? `primary` : undefined,
                title: t(`tcBlockedHint`),
              },
              t(`tcBlockedOnly`),
            ),
            h(Filter, {
              label: t(`tcStatus`),
              value: status,
              onChange: setStatus,
              options: [{ value: ``, label: t(`tcAllStatus`) }].concat(STATUSES.map((value) => ({ value, label: taskStatusLabel(t, value) }))),
            }),
            h(Filter, {
              label: t(`tcLane`),
              value: lane,
              onChange: setLane,
              options: [{ value: ``, label: t(`tcAllLanes`) }].concat(ROLES.map((value) => ({ value, label: roleLabel(t, value) }))),
            }),
            h(Filter, {
              label: t(`tcOwner`),
              value: owner,
              onChange: setOwner,
              options: [{ value: ``, label: t(`tcAllOwners`) }, { value: `__none__`, label: t(`tcUnownedOnly`) }]
                .concat(owners.map((name) => ({ value: name, label: name }))),
            }),
            h(Filter, {
              label: t(`tcSort`),
              value: sort,
              onChange: setSort,
              options: [
                { value: `updated`, label: t(`tcSortUpdated`) },
                { value: `created`, label: t(`tcSortCreated`) },
                { value: `status`, label: t(`tcSortStatus`) },
              ],
            }),
            filtered
              ? h(
                  Btn,
                  {
                    onClick: () => {
                      setQuery(``)
                      setStatus(``)
                      setLane(``)
                      setOwner(``)
                    },
                  },
                  t(`tcClear`),
                )
              : null,
          ),
        ),
        rows.length === 0
          ? h(`div`, { className: `td-empty` }, t(`tcNoTasks`))
          : shown.length === 0
            ? h(`div`, { className: `td-empty` }, t(`tcEmpty`))
            : h(
                `div`,
                { className: `td-table` },
                h(
                  `div`,
                  { className: `td-task-row td-task-row--head` },
                  h(
                    `div`,
                    { className: `td-task-line` },
                    h(`span`, null, t(`tcStatus`)),
                    h(`span`, null, t(`tasks`)),
                    h(`span`, { className: `td-task-accept` }, t(`colAcceptance`)),
                    h(`span`, { className: `td-task-lane` }, t(`tcLane`)),
                    h(`span`, { className: `td-task-owner` }, t(`tcOwner`)),
                    h(`span`, { className: `td-task-age` }, t(`colUpdated`)),
                    h(`span`, { className: `td-task-chevron`, 'aria-hidden': `true` }, ``),
                  ),
                ),
                react.Children.toArray(
                  display.map((entry) => {
                    if (entry.kind === `head`) {
                      const { block } = entry
                      const done = block.rows.filter((row) => row.task.status === `done`).length
                      const waiting = block.group === null ? [] : block.group.waitingOn ?? []
                      return h(
                        `div`,
                        { key: entry.key, className: `td-group-head` },
                        block.group === null
                          ? null
                          : h(`span`, { className: `td-group-kind td-group-kind--${block.group.kind}` }, groupKindLabel(t, block.group.kind)),
                        h(
                          `span`,
                          { className: `td-group-name` },
                          block.group === null
                            ? `${block.project === null ? `` : `${block.project.name} · `}${t(`groupUngrouped`)}`
                            : groupTitle(t, block.group) === `` ? `` : groupTitle(t, block.group),
                        ),
                        h(`span`, { className: `td-group-meta` }, t(`projectTasks`, { done, total: block.rows.length })),
                        block.group === null || waiting.length === 0
                          ? null
                          : h(`span`, { className: `td-group-blocked` }, t(`groupWaiting`, { list: waiting.map((item) => item.name).join(`, `) })),
                      )
                    }
                    const row = entry.row
                    const open = openId === row.task.id
                    return h(
                      `div`,
                      { key: row.task.id, className: open ? `td-task-row td-task-row--open` : `td-task-row` },
                      h(
                        `button`,
                        {
                          type: `button`,
                          className: `td-task-line`,
                          title: open ? t(`tcCloseRow`) : t(`tcOpenRow`),
                          onClick: () => setOpenId(open ? null : row.task.id),
                        },
                        h(`span`, { className: `td-status td-status--${row.task.status}` }, taskStatusLabel(t, row.task.status)),
                        h(
                          `span`,
                          { className: `td-task-main` },
                          h(`span`, { className: `td-task-title` }, row.task.title),
                          scope === null ? h(`span`, { className: `td-task-sub` }, row.team.name) : null,
                        ),
                        h(
                          `span`,
                          { className: `td-task-accept` },
                          row.task.acceptance === undefined || row.task.acceptance === `` ? `—` : row.task.acceptance,
                        ),
                        h(`span`, { className: `td-task-lane` }, roleLabel(t, row.task.lane ?? `dev`)),
                        h(`span`, { className: `td-task-owner` }, row.task.owner === null || row.task.owner === undefined ? t(`unowned`) : row.task.owner),
                        h(`span`, { className: `td-task-age` }, age(t, row.task.updatedAt ?? row.task.createdAt, now)),
                        h(`span`, { className: `td-task-chevron`, 'aria-hidden': `true` }, open ? `▾` : `▸`),
                      ),
                      open
                        ? h(
                            `div`,
                            { className: `td-task-detail` },
                            h(TaskCard, { task: row.task, team: row.team, act: desk.act, t, busy, mode, me, compact: true, now }),
                          )
                        : null,
                    )
                  }),
                ),
              ),
      )
    }

    /** People are a page of their own, not a band under the board. */
    function PeopleView({ teams, scope, mode, t, desk, now }) {
      const list = scope === null ? teams : [scope]
      const sections = list.map((team) =>
          h(
            `section`,
            { key: team.id, className: `td-section` },
            h(
              `div`,
              { className: `td-section-head` },
              h(`h2`, { className: `td-section-title` }, scope === null ? team.name : t(`members`)),
              h(`span`, { className: `td-section-count` }, t(`memberCount`, { count: (team.members ?? []).length })),
              h(`span`, { className: `td-spacer` }),
              mode === `host` ? h(InviteForm, { team, act: desk.act, t, busy: desk.busy }) : null,
              mode === `host` ? h(StaffForm, { team, act: desk.act, t, busy: desk.busy }) : null,
            ),
            (team.members ?? []).length === 0
              ? h(`div`, { className: `td-empty` }, t(`noMembers`))
              : h(
                  `div`,
                  { className: `td-members` },
                  react.Children.toArray(
                    team.members.map((member) =>
                      h(MemberCard, { key: member.key, member, team, act: desk.act, t, busy: desk.busy, now, canManage: mode === `host` }),
                    ),
                  ),
                ),
            (team.invites ?? []).length === 0
              ? null
              : h(
                  `div`,
                  { className: `td-invites` },
                  h(`span`, { className: `td-section-title` }, t(`invites`)),
                  react.Children.toArray(
                    team.invites.map((invite) =>
                      h(
                        `div`,
                        { key: invite.code, className: `td-invite-row` },
                        h(`span`, { className: `td-invite-who` }, `${invite.memberName} · ${roleLabel(t, invite.role)}`),
                        h(`span`, { className: `td-invite-code` }, invite.code),
                        h(`span`, { className: `td-invite-note` }, invite.note === `` ? age(t, invite.createdAt, now) : `${invite.note} · ${age(t, invite.createdAt, now)}`),
                      ),
                    ),
                  ),
                ),
          ),
        )
      if (mode === `member`) sections.push(h(LeaveTeam, { key: `leave`, act: desk.act, t, busy: desk.busy }))
      return react.Children.toArray(sections)
    }

    /** The one action a seat always keeps, wherever the project stands. */
    function LeaveTeam({ act, t, busy }) {
      return h(
        `section`,
        { className: `td-section` },
        h(
          `div`,
          { className: `td-section-head` },
          h(`h2`, { className: `td-section-title` }, t(`seat`)),
          h(`span`, { className: `td-spacer` }),
          h(Danger, {
            label: t(`leave`),
            confirm: t(`confirmLeave`),
            t,
            disabled: busy,
            onConfirm: () => { void act({ op: `leave` }) },
          }),
        ),
      )
    }

    /** Decisions and reports, together: the part of the work addressed to a person. */
    function InboxView({ teams, scope, t, desk, now, notices }) {
      const list = scope === null ? teams : [scope]
      const asks = []
      for (const team of list) {
        for (const ask of team.asks ?? []) asks.push({ team, ask })
      }
      return h(
        `div`,
        { className: `td-inbox` },
        h(
          `section`,
          { key: `decisions`, className: `td-section` },
          h(
            `div`,
            { className: `td-section-head` },
            h(`h2`, { className: `td-section-title` }, t(`decisions`)),
            h(`span`, { className: `td-section-count` }, String(asks.length)),
          ),
          asks.length === 0
            ? h(`div`, { className: `td-empty` }, t(`noDecisions`))
            : h(
                `div`,
                { className: `td-asks` },
                react.Children.toArray(
                  asks.map(({ team, ask }) =>
                    h(
                      `div`,
                      { key: ask.id, className: `td-ask-block` },
                      h(`span`, { className: `td-ask-team` }, team.name),
                      h(AskCard, { ask, act: desk.act, t, busy: desk.busy }),
                    ),
                  ),
                ),
              ),
        ),
        h(Notices, {
          key: `notices`,
          notices: notices
            .filter((notice) => scope === null || notice.teamId === undefined || notice.teamId === scope.id),
          teams,
          t,
          now,
        }),
      )
    }

    function ViewTabs({ view, counts, t, onPick }) {
      return h(
        `nav`,
        { className: `td-views`, role: `tablist` },
        react.Children.toArray(
          VIEWS.map((entry) => {
            const count = counts[entry.id]
            return h(
              `button`,
              {
                key: entry.id,
                type: `button`,
                role: `tab`,
                'aria-selected': view === entry.id ? `true` : `false`,
                className: view === entry.id ? `td-view-btn td-view-btn--on` : `td-view-btn`,
                onClick: () => onPick(entry.id),
              },
              t(entry.label),
              typeof count === `number` && count > 0 ? h(`span`, { className: `td-view-n` }, String(count)) : null,
            )
          }),
        ),
      )
    }

    /** The empty profile: two doors, no empty board pretending to be one. */
    function StartPage({ snapshot, desk, t }) {
      const [createOpen, setCreateOpen] = react.useState(true)
      const [joinOpen, setJoinOpen] = react.useState(true)
      return h(
        `div`,
        { className: desk.busy ? `td-page td-busy` : `td-page` },
        h(
          `header`,
          { className: `td-head` },
          h(
            `div`,
            null,
            h(`div`, { className: `td-eyebrow` }, t(`workLabel`)),
            h(`h1`, { className: `td-title` }, t(`startTitle`)),
            h(`p`, { className: `td-goal` }, t(`startBody`)),
          ),
          h(HostBar, { snapshot, at: desk.at, busy: desk.busy, refresh: desk.refresh, t }),
        ),
        desk.note === null ? null : h(`div`, { className: `td-error` }, t(`failed`, { reason: desk.note })),
        h(
          `div`,
          { className: `td-start` },
          h(CreateTeam, {
            act: desk.act, t, busy: desk.busy,
            open: createOpen, onToggle: () => setCreateOpen((value) => !value),
          }),
          h(JoinTeam, {
            act: desk.act, t, busy: desk.busy,
            open: joinOpen, onToggle: () => setJoinOpen((value) => !value),
          }),
        ),
      )
    }

    /**
     * The list pane: projects are the unit of follow-up, laid out like the
     * native automation-task list. It stays put while a detail opens beside
     * it; a team is one tag on a row, never the axis of the whole page.
     */
    function ProjectFollow({ teams, t, desk, now, member, selectedKey, onSelect }) {
      const [filter, setFilter] = react.useState(`all`)
      const [query, setQuery] = react.useState(``)

      const { rows, total, all } = followRows(teams, t)
      // Members have no cross-project view; the whole-workspace row is a host
      // convenience, so it is absent from a member's list.
      const list = [
        ...(member ? [] : [all]),
        ...rows.filter((row) => row.tasks > 0 || row.state === `empty`),
      ]
      const q = query.trim().toLowerCase()
      const shown = list.filter((row) => {
        if (row.isAll) return filter === `all` && q === ``
        if (filter === `active` && row.state !== `active` && row.state !== `empty`) return false
        if (filter === `gate` && row.state !== `gate`) return false
        if (filter === `done` && row.state !== `done`) return false
        if (q !== `` && !`${row.name} ${row.goal ?? ``}`.toLowerCase().includes(q)) return false
        return true
      })
      const rank = { active: 0, gate: 0, empty: 1, done: 2 }
      const byState = (a, b) => rank[a.state] - rank[b.state] || a.percent - b.percent
      shown.sort((a, b) => {
        if (a.isAll) return -1
        if (b.isAll) return 1
        return byState(a, b)
      })

      // A team is a section, not another tag on a flat row. Each section is
      // headed by the team's own card and holds only that team's projects, so
      // the two levels never read as one mixed list. A section whose projects
      // the filter removed goes away with them: a lone header counting 0 leaves
      // a gap where the cards were and shifts the list under it.
      const allRow = shown.find((row) => row.isAll) ?? null
      const ownsProjects = new Set(
        rows.filter((row) => row.isAll !== true && row.isTeam !== true).map((row) => row.team?.id),
      )
      const sections = (teams ?? []).map((team) => {
        const header = rows.find((row) => row.isTeam === true && row.team?.id === team.id) ?? null
        return {
          team,
          header,
          projects: shown
            .filter((row) => row.isAll !== true && row.isTeam !== true && row.team?.id === team.id)
            .sort(byState),
          headerShown: header !== null && shown.some((row) => row.key === header.key),
        }
      }).filter((section) => section.projects.length > 0 || !ownsProjects.has(section.team.id))

      const renderCard = (row) => {
        const stateLabel = { active: t(`stateActive`), gate: t(`stateGate`), done: t(`stateDone`), empty: t(`stateEmpty`) }[row.state]
        const on = row.key === selectedKey
        return h(
          `article`,
          { key: row.key, className: on ? `td-projcard td-projcard--on` : `td-projcard` },
          h(
            `button`,
            {
              type: `button`,
              className: `td-projcard-open`,
              'aria-label': row.name,
              'aria-pressed': on ? `true` : `false`,
              title: row.goal || row.name,
              onClick: () => onSelect(row.key),
            },
            row.name,
          ),
          h(
            `div`,
            { className: `td-projcard-row` },
            h(`span`, { className: `td-projlead` }, `${row.percent}%`),
            h(
              `div`,
              { className: `td-projbody` },
              h(`div`, { className: `td-projtitle` }, row.name),
              row.goal ? h(`div`, { className: `td-projgoal` }, row.goal) : null,
              h(
                `div`,
                { className: `td-projmeta` },
                h(`span`, null, t(`cardSub`, { groups: row.groups, tasks: row.tasks })),
              ),
              h(`div`, { className: `td-projbar` }, h(`i`, { style: { width: `${row.percent}%` } })),
            ),
            h(`span`, { className: `td-projstatus td-projstatus--${row.state}` }, stateLabel),
          ),
        )
      }

      const renderTeamHead = (section) => {
        const head = section.header
        const on = head !== null && head.key === selectedKey
        return h(
          `article`,
          { className: on ? `td-teamcard td-teamcard--on` : `td-teamcard` },
          head === null ? null : h(
            `button`,
            {
              type: `button`,
              className: `td-teamcard-open`,
              'aria-label': section.team.name,
              'aria-pressed': on ? `true` : `false`,
              title: head.goal || section.team.name,
              onClick: () => onSelect(head.key),
            },
            section.team.name,
          ),
          h(
            `div`,
            { className: `td-teamcard-row` },
            h(`span`, { className: `td-team-mark` }),
            h(
              `div`,
              { className: `td-teamcard-body` },
              h(`div`, { className: `td-teamcard-name` }, section.team.name),
              head?.goal ? h(`div`, { className: `td-teamcard-goal` }, head.goal) : null,
            ),
            h(`span`, { className: `td-teamcard-count` }, String(section.projects.length)),
          ),
        )
      }

      const filters = [
        { id: `all`, label: t(`filterAll`) },
        { id: `active`, label: t(`filterActive`) },
        { id: `gate`, label: t(`filterGate`) },
        { id: `done`, label: t(`filterDone`) },
      ]

      return h(
        `section`,
        { className: `td-listpane` },
        h(
          `div`,
          { className: `td-listscroll` },
          h(
            `div`,
            { className: `td-wrap` },
            h(
              `div`,
              { className: `td-follow-head` },
              h(
                `div`,
                null,
                h(`div`, { className: `td-eyebrow` }, t(`workLabel`)),
                h(`h1`, null, t(`followTitle`)),
                h(`p`, { className: `td-follow-sub` }, t(`followSub`, {
                  projects: rows.length + (member ? 0 : 1), tasks: total, teams: teams.length,
                })),
              ),
              h(NewProjectAction, { teams, desk, t }),
            ),
            h(HostBar, { snapshot: desk.snapshot, at: desk.at, busy: desk.busy, refresh: desk.refresh, t }),
            h(
              `div`,
              { className: `td-follow-filters`, role: `tablist` },
              filters.map((entry) =>
                h(
                  `button`,
                  {
                    key: entry.id,
                    type: `button`,
                    role: `tab`,
                    'aria-selected': filter === entry.id ? `true` : `false`,
                    className: filter === entry.id ? `td-follow-filter td-follow-filter--on` : `td-follow-filter`,
                    onClick: () => {
                      setFilter(entry.id)
                      // Both tabs open at the top edge. Keeping the old offset
                      // would drop a shorter list halfway down, with its title,
                      // filters and search row already scrolled away.
                      if (typeof document !== `undefined`) document.querySelector(`.td-page`)?.scrollTo({ top: 0 })
                    },
                  },
                  entry.label,
                ),
              ),
            ),
            h(
              `div`,
              { className: `td-searchrow` },
              h(`input`, {
                className: `td-search`,
                type: `search`,
                value: query,
                placeholder: t(`searchProjects`),
                'aria-label': t(`searchProjects`),
                onChange: (event) => setQuery(event.target.value),
              }),
            ),
            noteOnFollow(desk, t, now),
            shown.length === 0
              ? h(
                  `div`,
                  { className: `td-follow-empty` },
                  h(FollowGlyph),
                  h(`h2`, null, t(`followEmpty`)),
                  h(`p`, null, t(`followEmptyHint`)),
                )
              : h(
                  `div`,
                  { className: `td-follow-groups` },
                  allRow === null ? null : renderCard(allRow),
                  sections.map((section) =>
                    h(
                      `div`,
                      { key: section.team.id, className: `td-team-section` },
                      renderTeamHead(section),
                      h(
                        `div`,
                        { className: `td-team-projects` },
                        section.projects.map(renderCard),
                      ),
                    ),
                  ),
                ),
          ),
        ),
      )
    }

    function noteOnFollow(desk, t, now) {
      return desk.note === null ? null : h(`div`, { className: `td-error` }, t(`failed`, { reason: desk.note }))
    }

    function FollowGlyph() {
      return h(
        `svg`,
        { width: 40, height: 40, viewBox: `0 0 24 24`, fill: `none`, 'aria-hidden': `true` },
        h(`rect`, { x: 3.5, y: 4, width: 17, height: 16, rx: 2.5, stroke: `currentColor`, strokeWidth: 1.4 }),
        h(`path`, { d: `M7 9h10M7 13h10M7 17h6`, stroke: `currentColor`, strokeWidth: 1.4, strokeLinecap: `round` }),
      )
    }

    /** Split create action: new project (primary) and a more-menu for teams. */
    function NewProjectAction({ teams, desk, t }) {
      const [which, setWhich] = react.useState(null)
      const [more, setMore] = react.useState(false)
      const [teamId, setTeamId] = react.useState(teams[0]?.id ?? ``)
      const [name, setName] = react.useState(``)
      const [goal, setGoal] = react.useState(``)
      const close = () => { setWhich(null); setName(``); setGoal(``) }
      const submit = async () => {
        if (name.trim() === `` || teamId === ``) return
        const result = await desk.act({ op: `projectCreate`, teamId, name: name.trim(), goal: goal.trim() })
        if (result === undefined) return
        close()
      }
      // Both doors carry the same create/collapse pair as the project form, so
      // the ⋯ menu never opens a form that cannot be closed again.
      if (which === `team`) return h(CreateTeam, { act: desk.act, t, busy: desk.busy, onCreated: close, onToggle: close })
      if (which === `join`) return h(JoinTeam, { act: desk.act, t, busy: desk.busy, onToggle: close })
      if (which === `project`) {
        // Same card as "new team" and "add member": title, one row of fields,
        // then the create/collapse pair. The team selector is always drawn, so
        // the third box sits in the same place whatever the roster looks like.
        return h(
          Form,
          {
            title: t(`newProject`),
            hint: t(`newProjectHint`),
            onSubmit: submit,
            t,
            busy: desk.busy,
            submitLabel: t(`create`),
            onToggle: close,
          },
          h(
            `div`,
            { className: `td-row td-form-fields` },
            h(Text, { value: name, onChange: setName, placeholder: t(`projectName`), onEnter: submit }),
            h(Text, { value: goal, onChange: setGoal, placeholder: t(`projectGoal`), onEnter: submit }),
            h(
              `select`,
              { className: `td-select`, value: teamId, onChange: (event) => setTeamId(event.target.value) },
              teams.map((team) => h(`option`, { key: team.id, value: team.id }, team.name)),
            ),
          ),
        )
      }
      return h(
        `div`,
        { className: `td-follow-actions` },
        h(Btn, { onClick: () => setWhich(`project`), tone: `primary` }, t(`newProject`)),
        h(
          `span`,
          { className: `td-follow-more-wrap` },
          h(
            `button`,
            {
              type: `button`,
              className: `td-btn`,
              'aria-label': t(`moreActions`),
              title: t(`moreActions`),
              onClick: () => setMore((value) => !value),
            },
            `⋯`,
          ),
          more
            ? h(
                `div`,
                { className: `td-follow-more` },
                h(`button`, { type: `button`, onClick: () => { setWhich(`team`); setMore(false) } }, t(`workNew`)),
                h(`button`, { type: `button`, onClick: () => { setWhich(`join`); setMore(false) } }, t(`workJoin`)),
              )
            : null,
        ),
      )
    }

    const DETAIL_MIN_PX = 380
    const DETAIL_MAX_RATIO = 0.72
    const DETAIL_WIDTH_KEY = `dsh.teamDesk.detailWidth`

    /** The width the reader last dragged the detail to, if any. */
    function readDetailWidth() {
      try {
        const value = Number(globalThis.window?.localStorage?.getItem(DETAIL_WIDTH_KEY))
        return Number.isFinite(value) && value >= DETAIL_MIN_PX ? Math.round(value) : null
      } catch { return null }
    }

    function storeDetailWidth(value) {
      try {
        if (value === null) globalThis.window?.localStorage?.removeItem(DETAIL_WIDTH_KEY)
        else globalThis.window?.localStorage?.setItem(DETAIL_WIDTH_KEY, String(value))
      } catch {}
    }

    /**
     * The page is watched all day, so what the reader was looking at should
     * survive a reload: the open project, the open card, the view and the queue
     * filter used to reset to the landing page every refresh, which lost the
     * place of someone mid-review. Reads are cached because the initial value
     * expression runs on every render.
     */
    const PREF_PREFIX = `dsh.teamDesk.`
    // Read straight through instead of caching: the cache made the value stale
    // in a second tab, and it hid the storage behind a private map that a test
    // (or a person clearing site data) could not reach.
    function readPref(key, fallback) {
      let value = fallback
      try {
        const raw = globalThis.window?.localStorage?.getItem(`${PREF_PREFIX}${key}`)
        if (raw !== undefined && raw !== null && raw !== ``) value = JSON.parse(raw)
      } catch {}
      return value
    }
    function writePref(key, value) {
      try {
        const store = globalThis.window?.localStorage
        if (store === undefined || store === null) return
        if (value === null || value === undefined || value === ``) store.removeItem(`${PREF_PREFIX}${key}`)
        else store.setItem(`${PREF_PREFIX}${key}`, JSON.stringify(value))
      } catch {}
    }

    /**
     * One page, two panes: the project list is the constant context, and the
     * selected project opens beside it the way the native automation-task
     * detail does. Team is a tag on the row and one tab in the detail — never
     * a rail that reorganises the whole page. The old stack of team rail,
     * project menu, project cards and group cards is gone: one list, then one
     * focused detail for the thing you picked.
     */
    function WorkbenchPage() {
      const t = ctx.locale.bind(NS)
      const desk = useDesk()
      const [flashLine, setFlashLine] = react.useState(null)
      // One timer, not one per message: a second flash must not be cleared early
      // by the timer the first one started, and a timer that outlives the page
      // must not touch state after unmount.
      const [flashTimer] = react.useState({ id: null })
      const flash = react.useCallback((line) => {
        if (flashTimer.id !== null) clearTimeout(flashTimer.id)
        setFlashLine(line)
        flashTimer.id = setTimeout(() => {
          flashTimer.id = null
          setFlashLine(null)
        }, 4000)
      }, [])
      react.useEffect(() => () => {
        if (flashTimer.id !== null) clearTimeout(flashTimer.id)
      }, [])
      const [view, setView] = react.useState(readPref(`view`, `overview`))
      const [selectedKey, setSelectedKey] = react.useState(readPref(`project`, null))
      const [openId, setOpenId] = react.useState(readPref(`task`, null))
      react.useEffect(() => { writePref(`view`, view) }, [view])
      react.useEffect(() => { writePref(`project`, selectedKey) }, [selectedKey])
      react.useEffect(() => { writePref(`task`, openId) }, [openId])
      const [dismissed, setDismissed] = react.useState(false)
      const [detailWidth, setDetailWidth] = react.useState(readDetailWidth())
      const [artifact, setArtifact] = react.useState(null)
      // Restoring the reader's place stays silent: the panel opens where it was
      // left (the prefs above), and a banner announcing it was noise on every
      // reload.
      // A drag that is still running when the page is replaced would keep a
      // pointermove listener attached to the window for the life of the tab.
      // Declared here, with the other hooks: a hook below the early returns
      // changes how many hooks a render calls, and React refuses to render at
      // all — which is a blank panel, not a small layout bug.
      const [drag] = react.useState({ stop: null })
      react.useEffect(() => () => {
        if (drag.stop !== null) drag.stop()
      }, [])
      const { snapshot, error, busy, note } = desk

      // A failed poll keeps the board it last read, so the error page is only
      // for a panel that has nothing to show yet. A reader who already has a
      // board gets a banner over it instead of losing their place.
      if (error !== null && snapshot === null) {
        return h(
          `div`,
          { className: `td-page` },
          h(`div`, { className: `td-notice td-notice--error` }, t(`unavailable`, { reason: error })),
          h(`div`, { className: `td-row` }, h(Btn, { onClick: desk.refresh }, t(`retry`))),
        )
      }
      if (snapshot === null) {
        return h(`div`, { className: `td-page` }, h(`div`, { className: `td-notice` }, `…`))
      }
      if (snapshot.ok === false) {
        return h(
          `div`,
          { className: `td-page` },
          h(`div`, { className: `td-notice td-notice--error` }, t(`unavailable`, { reason: snapshot.reason ?? `unavailable` })),
        )
      }

      const teams = snapshot.teams ?? []
      const member = snapshot.kind === `member`
      const me = snapshot.me ?? null

      if (teams.length === 0) return h(StartPage, { snapshot, desk, t })

      const { rows, all } = followRows(teams, t)
      // The list is the only navigation. A member has no cross-project view;
      // their team opens at once so the work is on screen from the first draw.
      const catalog = member ? rows : [all, ...rows]
      const picked = member && dismissed === false && selectedKey === null
        ? catalog.find((row) => row.isTeam === true) ?? null
        : catalog.find((row) => row.key === selectedKey) ?? null
      const scope = picked === null || picked.isAll
        ? null
        : picked.isTeam
          ? picked.team
          : { ...picked.team, projectName: picked.project.name,
              tasks: (picked.team.tasks ?? []).filter((task) => task.projectId === picked.project.id) }
      const project = picked === null || picked.isAll || picked.isTeam ? null : picked.project
      const projects = scope === null ? [] : scope.projects ?? []
      const scoped = scope
      const rowsInScope = taskRows(scoped === null ? teams : [scoped])
      const notices = snapshot.notices ?? []
      const scopedNotices = notices.filter((notice) => scope === null || notice.teamId === undefined || notice.teamId === scope.id)
      const scopedAsks = (scope === null ? teams : [scope]).reduce((sum, team) => sum + (team.asks ?? []).length, 0)
      // Every badge counts what its view will draw, so a scoped detail never
      // advertises work that lives in another project.
      // One queue, built once for the badge and once by the view it belongs to:
      // both ask the same question, so they must not be able to disagree.
      const queueTeams = scoped === null ? teams : [scoped]
      const viewer = { mode: member ? `member` : `host`, role: me?.role, lane: me?.lane }
      const counts = {
        overview: decisionQueue({
          teams: queueTeams,
          notices: scopedNotices,
          t,
          now: snapshot.now,
          viewer,
        }).length,
        tasks: rowsInScope.length,
        timeline: scoped === null ? 0 : (scoped.tasks ?? []).length,
        people: scope === null
          ? teams.reduce((sum, team) => sum + (team.members ?? []).length, 0)
          : (scope.members ?? []).length,
        inbox: scopedAsks + scopedNotices.length,
      }

      const goView = (next) => {
        const entry = VIEWS.find((item) => item.id === next)
        // A single-team view needs a team behind it. If the whole-workspace row
        // is selected, fall into the first team rather than show a dead view.
        if (entry !== undefined && entry.scope === true && scope === null) {
          const first = catalog.find((row) => row.isTeam === true)
          if (first !== undefined) setSelectedKey(first.key)
        }
        setView(next)
      }
      // Opening a task selects the list row that holds it, then switches the
      // detail to the queue where the card can actually be acted on.
      const openTask = (nextTeam, nextTask) => {
        const match = catalog.find((row) => row.team !== undefined && row.team.id === nextTeam
          && (row.isTeam === true || (row.project !== null && (row.team.tasks ?? []).some(
            (task) => task.id === nextTask && task.projectId === row.project.id))))
        if (match !== undefined) setSelectedKey(match.key)
        setView(`tasks`)
        setOpenId(nextTask)
      }
      const openInbox = (nextTeam) => {
        const match = catalog.find((row) => row.isTeam === true && row.team.id === nextTeam)
        if (match !== undefined) setSelectedKey(match.key)
        setView(`inbox`)
      }
      // An artifact card is the one control that asks for a document body.
      // Everything else on the board only ever sees metadata.
      const openArtifact = (doc) => {
        const at = { teamId: picked.team.id, projectId: picked.project.id, path: doc.path }
        setArtifact({ ...at, status: `loading`, doc: null, error: null })
        desk.act({ op: `docRead`, ...at }).then((value) => {
          if (value !== undefined && typeof value.body === `string`) {
            setArtifact({ ...at, status: `ready`, doc: value, error: null })
          } else {
            setArtifact({ ...at, status: `error`, doc: null, error: null })
          }
        })
      }
      // Save one artifact to disk. Reuse the body already in the reader when
      // it is this document; otherwise fetch it through the same docRead wire
      // the reader uses. Text always goes through a Blob — never injected HTML.
      const downloadArtifact = (doc) => {
        const at = { teamId: picked.team.id, projectId: picked.project.id, path: doc.path }
        const save = (body) => {
          if (typeof document === `undefined` || typeof URL.createObjectURL !== `function`) return
          const blob = new Blob([body], { type: `text/markdown;charset=utf-8` })
          const url = URL.createObjectURL(blob)
          const anchor = document.createElement(`a`)
          anchor.href = url
          anchor.download = doc.path
          document.body.appendChild(anchor)
          anchor.click()
          anchor.remove()
          setTimeout(() => URL.revokeObjectURL(url), 1000)
        }
        // The reader is keyed by team + project + path, not by path alone: two
        // projects can each hold `plan.md`, and matching on the bare path saved
        // the other project's body under this file's name.
        if (
          artifact !== null
          && artifact.teamId === at.teamId
          && artifact.projectId === at.projectId
          && artifact.path === doc.path
          && artifact.status === `ready`
          && artifact.doc !== null
        ) {
          save(artifact.doc.body)
          return
        }
        desk.act({ op: `docRead`, ...at }).then((value) => {
          if (value === undefined || typeof value.body !== `string`) {
            flash(t(`downloadFailed`, { path: doc.path }))
            return
          }
          save(value.body)
        })
      }
      /** What a document said before: fetched only when the reader asks. */
      const loadHistory = (at) => {
        desk.act({ op: `docHistory`, ...at }).then((value) => {
          setArtifact((previous) => (previous === null || previous.path !== at.path
            ? previous
            : { ...previous, history: Array.isArray(value?.entries) ? value.entries : [] }))
        })
      }
      const restoreDoc = (at, revision) => {
        desk.act({ op: `docRestore`, ...at, revision }).then(() => openArtifact({ path: at.path }))
      }
      const publishDoc = (at) => {
        desk.act({ op: `docPublish`, ...at }).then(() => openArtifact({ path: at.path }))
      }
      // A delivery and the card that produced it are one record: either side
      // opens the other, so nobody has to search for the task by its id.
      const openTaskById = (taskId) => {
        const found = taskRows(scoped === null ? teams : [scoped]).find((row) => row.task.id === taskId)
        if (found === undefined) return
        if (found.team.id !== picked?.team?.id) setSelectedKey(found.team.id)
        setView(`tasks`)
        setOpenId(taskId)
      }
      const closeDetail = () => {
        setSelectedKey(null)
        setDismissed(true)
        setOpenId(null)
        setArtifact(null)
      }

      // The divider the reader drags: the detail keeps the width it was left
      // at, the list takes what remains, and neither pane is ever narrower
      // than a list row can be read in.
      const detailBox = (event) => event?.currentTarget?.closest?.(`.td-workspace`)?.getBoundingClientRect?.() ?? null
      const clampDetail = (box, value) => Math.max(DETAIL_MIN_PX, Math.min(Math.round(box.width * DETAIL_MAX_RATIO), Math.round(value)))
      const startResize = (event) => {
        if (typeof window === `undefined`) return
        const box = detailBox(event)
        if (box === null) return
        event.preventDefault?.()
        let width = detailWidth === null ? Math.round(box.width * 0.46) : detailWidth
        const move = (moveEvent) => {
          width = clampDetail(box, box.right - moveEvent.clientX)
          setDetailWidth(width)
        }
        const stop = () => {
          drag.stop = null
          window.removeEventListener(`pointermove`, move)
          window.removeEventListener(`pointerup`, stop)
          storeDetailWidth(width)
        }
        drag.stop = stop
        window.addEventListener(`pointermove`, move)
        window.addEventListener(`pointerup`, stop)
      }
      const resetDetail = () => {
        setDetailWidth(null)
        storeDetailWidth(null)
      }
      const nudgeDetail = (event) => {
        if (event.key === `Home`) {
          event.preventDefault?.()
          resetDetail()
          return
        }
        // Left widens the detail because the detail sits on the right.
        const delta = event.key === `ArrowLeft` ? 24 : event.key === `ArrowRight` ? -24 : 0
        if (delta === 0) return
        const box = detailBox(event)
        if (box === null) return
        event.preventDefault?.()
        const base = detailWidth === null ? Math.round(box.width * 0.46) : detailWidth
        const next = clampDetail(box, base + delta)
        setDetailWidth(next)
        storeDetailWidth(next)
      }

      let body
      if (view === `tasks`) {
        body = h(TasksView, { teams, scope: scoped, projects, mode: member ? `member` : `host`, me, t, desk, now: snapshot.now, openId, setOpenId, flash })
      } else if (view === `timeline`) {
        body = scoped === null
          ? h(`div`, { className: `td-notice` }, t(`needTeam`))
          : h(Gantt, {
              rows: taskRows([scoped]),
              t,
              now: snapshot.now,
              showTeam: false,
              onOpen: (id) => {
                setOpenId(id)
                setView(`tasks`)
              },
            })
      } else if (view === `people`) {
        body = h(PeopleView, { teams, scope, mode: member ? `member` : `host`, t, desk, now: snapshot.now })
      } else if (view === `inbox`) {
        body = h(InboxView, {
          teams,
          scope,
          t,
          desk,
          now: snapshot.now,
          notices,
        })
      } else {
        body = h(Overview, {
          teams,
          scope: scoped,
          project,
          mode: member ? `member` : `host`,
          me,
          t,
          now: snapshot.now,
          notices,
          desk: { ...desk, flash },
          onOpen: openTask,
          onPick: (next) => {
            const match = catalog.find((row) => row.isTeam === true && row.team.id === next)
            if (match !== undefined) setSelectedKey(match.key)
            setView(`overview`)
          },
          onInbox: openInbox,
        })
      }

      const allTasks = taskRows(teams).map((row) => row.task)
      const detailTasks = rowsInScope.map((row) => row.task)
      const detail = picked === null ? null : h(
        `section`,
        { className: `td-detail` },
        h(`div`, {
          className: `td-detail-resize`,
          role: `separator`,
          tabIndex: 0,
          'aria-orientation': `vertical`,
          'aria-label': t(`resizeDetail`),
          title: t(`resizeDetail`),
          onPointerDown: startResize,
          onKeyDown: nudgeDetail,
          onDoubleClick: resetDetail,
        }),
        h(
          `div`,
          { className: `td-detail-scroll` },
          h(
            `div`,
            { className: `td-detail-head` },
            h(`button`, {
              type: `button`, className: `td-detail-close`,
              'aria-label': t(`closeDetail`), title: t(`closeDetail`), onClick: closeDetail,
            }, `×`),
            // Below 900px the list is hidden to give the detail the width, so the
            // way back has to be on screen: the corner × was the only control and
            // it reads as "close the panel", not "go back to the list".
            h(`button`, {
              type: `button`,
              className: `td-detail-back`,
              onClick: closeDetail,
            }, t(`backToList`)),
            h(`div`, { className: `td-eyebrow` }, t(`workLabel`)),
            h(`h2`, { className: `td-detail-title` }, picked.name),
            h(`p`, { className: `td-detail-goal` }, picked.goal === undefined || picked.goal === `` ? t(`detailNoGoal`) : picked.goal),
            picked.isAll
              ? h(Progress, { progress: rollup(allTasks), tasks: allTasks, t })
              : h(Progress, { progress: rollup(detailTasks), tasks: detailTasks, t }),
            h(
              `div`,
              { className: `td-detail-tags` },
              picked.isAll || picked.isTeam
                ? null
                : h(`span`, { className: `td-tag` }, `${t(`detailTeam`)} ${picked.team.name}`),
              h(`span`, { className: `td-tag` }, t(`cardSub`, { groups: picked.groups, tasks: picked.tasks })),
              member && me !== null
                ? h(`span`, { className: `td-tag` }, t(`memberMode`, { name: me.name, role: roleLabel(t, me.role) }))
                : null,
            ),
            // A team with no tasks is a container, not a record: it can be
            // removed from its own page. A team that holds cards cannot — the
            // button is simply not drawn, and the Host refuses the call too.
            picked.isTeam && member !== true && (picked.team.tasks ?? []).length === 0
              ? h(
                  `div`,
                  { className: `td-row td-team-danger` },
                  h(Danger, {
                    label: t(`deleteTeam`),
                    confirm: t(`confirmDeleteTeam`),
                    t,
                    disabled: busy,
                    onConfirm: () => {
                      void desk.act({ op: `deleteTeam`, teamId: picked.team.id }).then((value) => {
                        if (value === undefined) return
                        setSelectedKey(null)
                        setView(`overview`)
                      })
                    },
                  }),
                )
              : null,
          ),
          picked.isAll || picked.isTeam
            ? picked.isTeam && (picked.team.projects ?? []).length === 0
              ? h(`div`, { className: `td-notice` }, t(`projectBlank`))
              : null
            : h(GroupStrip, { project: picked.project, t, onPickGroup: () => setView(`tasks`) }),
          picked.isAll || picked.isTeam || picked.project === undefined || picked.project === null
            ? null
            : h(
                `div`,
                null,
                h(DocPage, {
                  docs: picked.project.docs ?? [],
                  t,
                  onOpen: openArtifact,
                  onDownload: downloadArtifact,
                  onOpenTask: openTaskById,
                  onPublish: (doc) => publishDoc({ teamId: picked.team.id, projectId: picked.project.id, path: doc.path }),
                }),
                artifact === null || (picked.isTeam !== true && (picked.project === undefined || picked.project === null || artifact.projectId !== picked.project.id))
                  ? null
                  : h(ArtifactReader, {
                      artifact,
                      t,
                      onClose: () => setArtifact(null),
                      onHistory: (at) => loadHistory(at),
                      onRestore: (at, revision) => restoreDoc(at, revision),
                      onPublish: (at) => publishDoc(at),
                    }),
              ),
          picked.isAll || picked.isTeam || member
            ? null
            : h(GroupForm, {
                team: picked.team, project: picked.project, act: desk.act, t, busy,
                onCreated: () => setView(`tasks`),
              }),
          h(ViewTabs, { view, counts, t, onPick: goView }),
          note === null ? null : h(`div`, { className: `td-error` }, t(`failed`, { reason: note })),
          flashLine === null ? null : h(`div`, { className: `td-meta td-flash` }, flashLine),
          h(`div`, { className: `td-detail-body` }, body),
        ),
      )

      return h(
        `div`,
        { className: busy ? `td-page td-page--workspace td-busy` : `td-page td-page--workspace` },
        // A failed poll leaves the last board on screen, so the reader is told
        // it may be stale rather than losing it. The banner sits at the top of
        // the workspace, above both panes, so it shows whatever is open.
        error === null ? null : h(`div`, { className: `td-error td-error--stale` }, t(`staleBoard`, { reason: error })),
        h(
          `div`,
          {
            className: picked === null ? `td-workspace` : `td-workspace td-workspace--detail`,
            style: detailWidth === null ? undefined : { '--td-detail-w': `${detailWidth}px` },
          },
          h(ProjectFollow, {
            teams, t, desk, now: snapshot.now, member,
            selectedKey: picked === null ? null : picked.key,
            onSelect: (key) => {
              setSelectedKey(key)
              setDismissed(false)
              setView(`overview`)
              setOpenId(null)
              setArtifact(null)
            },
          }),
          detail,
        ),
      )
    }

    /** Sidebar glyph: three columns, the middle one taller, as a board reads. */
    function BoardIcon({ size }) {
      const edge = typeof size === `number` ? size : 16
      return h(
        `svg`,
        { width: edge, height: edge, viewBox: `0 0 16 16`, fill: `none`, 'aria-hidden': `true` },
        h(`rect`, { x: 1.5, y: 3, width: 3.4, height: 7, rx: 1, stroke: `currentColor`, strokeWidth: 1.2 }),
        h(`rect`, { x: 6.3, y: 3, width: 3.4, height: 10, rx: 1, stroke: `currentColor`, strokeWidth: 1.2 }),
        h(`rect`, { x: 11.1, y: 3, width: 3.4, height: 5, rx: 1, stroke: `currentColor`, strokeWidth: 1.2 }),
      )
    }

    function apply(host) {
      ctx = host
      ctx.effect(() => ctx.locale.register(NS, { en }), `team-desk: board dictionaries`)
      const t = ctx.locale.bind(NS)

      // One entry, one key: the board and the queue are views of the same
      // workspace now, not two pages that happen to share a data source.
      ctx.slots.inject(`main`, () =>
        ctx.slots.register(
          { name: `main`, key: PANEL_ID, locale: NS },
          WorkbenchPage,
        ),
      )
      ctx.slots.inject(`sidebar.panellist`, () =>
        ctx.slots.register(
          { name: `sidebar.panellist`, id: PANEL_ID, order: 30, locale: NS, label: () => t(`panel`) },
          BoardIcon,
        ),
      )
    }

    exports.apply = apply
    exports.inject = [`slots`, `locale`, `connection`]
    exports.name = `team-desk-board`
    return module.exports
  },
})
