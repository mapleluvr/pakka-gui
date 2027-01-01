import { useEffect, useRef, useState } from "react";
import { RetrySettings } from "../conversations/retry/RetrySettings.js";
import { supported as supportsRetries } from "../conversations/retry/service.js";
import { UiIcon } from "../../sdk/icons.js";
import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Layout, LayoutContent, LayoutFooter, LayoutHeader } from "@astryxdesign/core/Layout";
import { Selector } from "@astryxdesign/core/Selector";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  decodeConversationProfileState,
  decodePresetChange,
  decodeProfileChange,
  presetIntent,
  profileFields,
  profileOverrides,
  rebaseConversationProfile,
  resolveProfileConflict,
  sameProfileValue,
  setConversationProfileMode,
  type ConversationProfileState,
  type ConversationProfileView as ProfileView,
  type PresetRow,
  type ProfileChange,
  type ProfileField,
  type ProfileIssue,
  type ProfileSource,
  type ProfileValues,
} from "@pakka/protocol/webui";
import type { UiViewProps } from "@pakka/webui-sdk";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";
import { conversationReference } from "../../integrations/pakka/resources.js";
import {
  ProfileFields,
  ProfileTabs,
  fieldLabels,
  formatProfileValue,
  useNarrowProfile,
} from "./ProfileFields.js";
import {
  profileKey,
  readProfileDraft,
  storeProfileDraft,
  useProfileMutation,
} from "./profileState.js";
import { profileCheckSubject, profileDraftChanges } from "./profileComparison.js";
import "./profiles.css";

const sections = [
  { id: "basic", label: "基础配置" },
  { id: "capabilities", label: "插件与 Skill" },
  { id: "source", label: "来源与变更" },
] as const;
const messageForIssue: Record<ProfileIssue["code"], string> = {
  "unavailable-plugin": "插件在当前执行配置中不可用，保存后仍保留期望启用项。",
  "unavailable-skill": "当前目录未发现这些 Skill，保存后仍保留选择。",
  "incompatible-model": "节点目前无法使用此模型。请选择可用模型。",
  "incompatible-directory": "节点目前无法使用此目录。请选择其他目录。",
  "incompatible-thinking": "当前模型不支持此 Thinking 级别。请选择兼容级别。",
};
type Draft = Readonly<{ base: ConversationProfileState; profile: ConversationProfileState }>;
function decodeDraft(raw: unknown): Draft {
  if (typeof raw !== "object" || !raw || !("base" in raw) || !("profile" in raw))
    throw new Error("无效的 Profile 草稿");
  return {
    base: decodeConversationProfileState(raw.base),
    profile: decodeConversationProfileState(raw.profile),
  };
}
const same = (a: unknown, b: unknown) => presetIntent(a) === presetIntent(b);
const sourceFrom = ({ id, revision, values }: ProfileSource): ProfileSource => ({
  id,
  revision,
  values,
});

export function ConversationProfileView({
  ui,
  bindings: connection,
}: UiViewProps<PakkaConnection>) {
  const reference = conversationReference(ui.resource);
  const key = profileKey(connection, reference.sessionId, reference.conversationId);
  const [view, setView] = useState<ProfileView | null>(null);
  const [presets, setPresets] = useState<readonly PresetRow[]>([]);
  const [draft, setDraft] = useState(() => readProfileDraft(key, decodeDraft));
  const [part, setPart] = useState<(typeof sections)[number]["id"]>("basic");
  const [retryOpen, setRetryOpen] = useState(false);
  const [dialog, setDialog] = useState<"review" | "promote" | "preview" | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const refreshGeneration = useRef(0);
  const { ref, narrow } = useNarrowProfile();
  const requestKey = `${key}.operation`;
  const decode = (raw: unknown) => {
    const value = decodeProfileChange(raw);
    if (
      value.target.sessionId !== reference.sessionId ||
      value.target.conversationId !== reference.conversationId
    )
      throw new Error("Profile 请求与当前对话不符");
    return value;
  };
  const mutation = useProfileMutation(
    requestKey,
    ui,
    connection,
    decode,
    async (change, signal) =>
      !!(
        await connection.services.request({ op: "conversation-profile.write", change }, { signal })
      ).receipt,
    async (original, signal) =>
      !!(
        await connection.services.request(
          { op: "conversation-profile.lookup", original },
          { signal },
        )
      ).receipt,
    (original) => {
      if (draft && same(draft.profile, original.profile)) store(null);
      setNotice("保存已确认。");
      void refresh();
    },
  );
  const promotion = useProfileMutation(
    profileKey(connection, "catalog-operation"),
    ui,
    connection,
    decodePresetChange,
    async (change, signal) =>
      !!(await connection.services.request({ op: "agent-presets.write", change }, { signal })),
    async (original, signal) =>
      (await connection.services.request({ op: "agent-presets.lookup", original }, { signal }))
        .committed,
    () => {
      setDialog(null);
      setNotice("全局 Preset 保存已确认。");
      void refresh();
    },
  );
  function store(next: Draft | null) {
    setDraft(next);
    storeProfileDraft(key, next);
  }
  async function refresh(signal = requestSignal(ui.signal, connection)) {
    const generation = ++refreshGeneration.current;
    const active = () => !signal.aborted && generation === refreshGeneration.current;
    try {
      const { resolution } = await connection.services.request(
        { op: "resource.resolve", reference },
        { signal },
      );
      if (!active()) return;
      if (resolution.status !== "loaded") throw new Error("当前对话暂未加载。");
      const { view: next } = await connection.services.request(
        { op: "conversation-profile.read", target: resolution.target },
        { signal },
      );
      if (!active()) return;
      setView(next);
      setOffline(false);
      setError("");
      setDraft((local) => {
        if (!local || same(local.base, next.profile)) return local;
        if (
          local.base.mode !== "append" ||
          local.base.source.id !== next.profile.source.id ||
          next.profile.mode !== "append" ||
          next.profile.source.revision <= local.base.source.revision ||
          !same(rebaseConversationProfile(local.base, next.profile.source), next.profile)
        )
          return local;
        const profile =
          local.profile.mode === "append"
            ? rebaseConversationProfile(local.profile, next.profile.source)
            : local.profile;
        const rebased = { base: next.profile, profile };
        storeProfileDraft(key, rebased);
        setNotice(
          profile.conflicts.length
            ? "已同步来源。请审阅与草稿重叠的字段。"
            : `已继承来源 v${next.profile.source.revision} 的无冲突修改。`,
        );
        return rebased;
      });
      if (connection.person.role === "admin" && connection.person.resources === "*") {
        const { catalog } = await connection.services.request(
          { op: "agent-presets.read" },
          { signal },
        );
        if (active()) setPresets(catalog.presets);
      }
    } catch (reason) {
      if (active()) {
        setOffline(true);
        setError(describeFailure(reason, "read"));
      }
    } finally {
      if (active()) setLoading(false);
    }
  }
  useEffect(() => {
    if (mutation.pending) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([requestSignal(ui.signal, connection), controller.signal]);
    void refresh(signal);
    const interval = window.setInterval(() => {
      if (ui.getLocation()?.instanceId === ui.instanceId) void refresh(signal);
    }, 12000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [connection, ui, mutation.pending]);
  const saved = view?.profile;
  const profile = draft?.profile ?? saved;
  const locked = !!mutation.pending || mutation.busy || !!promotion.pending || promotion.busy;
  const dirty = !!draft && (!saved || !same(draft.profile, saved));
  const stale = !!(draft && saved && !same(draft.base, saved));
  const canWrite =
    !!view?.canConfigure && !offline && !stale && !locked && !connection.signal.aborted;
  const changes = profile ? profileOverrides(profile.source.values, profile.desired) : [];
  const conflicts = profile?.conflicts ?? [];
  const alternatePresets = presets.filter(({ id }) => id !== profile?.source.id);
  const sourceName =
    presets.find(({ id }) => id === profile?.source.id)?.name ?? profile?.source.id;
  const latestSource =
    profile && view?.latestSource?.id === profile.source.id ? view.latestSource : profile?.source;
  const checked = view && profileCheckSubject(view);
  const sourcePending = Boolean(saved && checked && !same(saved, checked));
  const saveError = mutation.pending ? "" : mutation.error;
  const issues = view?.issues ?? [];
  const saveBlocked =
    Boolean(profile && checked && same(profile, checked)) &&
    issues.some(({ blocking }) => blocking);
  const diff = saved && profile ? profileDraftChanges(saved, profile) : null;
  const diffCount = diff
    ? diff.fields.length + Number(diff.mode) + Number(diff.source) + Number(diff.conflicts)
    : 0;
  const sourceLabel = (value: ProfileSource) =>
    `${presets.find(({ id }) => id === value.id)?.name ?? value.id} · v${value.revision}`;
  const modeLabel = (mode: ConversationProfileState["mode"]) =>
    mode === "append" ? "追加变更" : "独立 Fork";
  const normalizedName = name.trim().normalize("NFKC").toLowerCase();
  const duplicateName = presets.some(
    (preset) => preset.name.normalize("NFKC").toLowerCase() === normalizedName,
  );
  let hiddenFields: "none" | "basic" | "capabilities" = "none";
  if (narrow) hiddenFields = part === "basic" ? "capabilities" : "basic";

  function edit(next: ConversationProfileState) {
    if (locked || !saved) return;
    store(same(next, saved) ? null : { base: draft?.base ?? saved, profile: next });
  }
  function update<Field extends ProfileField>(field: Field, value: ProfileValues[Field]) {
    if (!profile) return;
    edit({
      ...profile,
      desired: { ...profile.desired, [field]: value },
      conflicts: profile.conflicts.filter(
        (row) => row.field !== field || !sameProfileValue(value, profile.source.values[field]),
      ),
    });
  }
  function changeMode(mode: ConversationProfileState["mode"]) {
    if (!profile || !latestSource) return;
    edit(setConversationProfileMode(profile, mode, latestSource));
  }
  async function save() {
    if (!profile || !view || !canWrite || saveBlocked) return;
    const change: ProfileChange = { target: view.target, requestId: crypto.randomUUID(), profile };
    if (!(await mutation.run(change))) return;
    store(null);
    setNotice("Profile 已保存。");
    await refresh();
  }
  function fieldDetail(field: ProfileField) {
    if (!profile) return null;
    const overlapping = conflicts.some((row) => row.field === field);
    const changed = changes.includes(field);
    const staged = saved && !sameProfileValue(profile.desired[field], saved.desired[field]);
    const effective = view?.effective[field];
    const fieldIssues = sourcePending ? [] : issues.filter((issue) => issue.field === field);
    if (!overlapping && !changed && !staged && !fieldIssues.length) return null;
    return (
      <div className="profile-field-meta">
        <div className="profile-marks">
          {changed && <span className="profile-mark">本地覆盖</span>}
          {staged && (
            <span className="profile-mark" data-tone="info">
              草稿
            </span>
          )}
          {overlapping && (
            <span className="profile-mark" data-tone="warning">
              重叠待阅
            </span>
          )}
          {fieldIssues.map((issue) => (
            <span key={issue.code} className="profile-mark" data-tone="warning">
              {issue.blocking ? "配置检查未通过" : "部分选择不可用"}
            </span>
          ))}
        </div>
        {(staged || fieldIssues.length > 0) && saved && (
          <dl className="profile-truth">
            <div>
              <dt>{staged ? "本次草稿" : "配置选择"}</dt>
              <dd>{formatProfileValue(profile.desired[field])}</dd>
            </div>
            <div>
              <dt>已保存</dt>
              <dd>{formatProfileValue(saved.desired[field])}</dd>
            </div>
            {effective !== undefined && (
              <div>
                <dt>当前采用</dt>
                <dd>{formatProfileValue(effective)}</dd>
              </div>
            )}
          </dl>
        )}
      </div>
    );
  }
  async function promote() {
    if (
      !view ||
      !profile ||
      !name.trim() ||
      duplicateName ||
      !canWrite ||
      dirty ||
      profile.mode !== "fork"
    )
      return;
    const ok = await promotion.run({
      requestId: crypto.randomUUID(),
      edits: [
        {
          kind: "promote",
          id: crypto.randomUUID(),
          target: view.target,
          name: name.trim(),
          description: "",
        },
      ],
    });
    if (ok) {
      setDialog(null);
      setNotice("已保存为全局 Preset。");
      await refresh();
    }
  }
  const dialogTitle =
    dialog === "preview"
      ? "本次保存预览"
      : dialog === "review"
        ? "审阅重叠项"
        : "保存为全局 Preset";
  const changesLabel = offline ? "离线草稿" : diffCount ? `${diffCount} 项待保存` : "有修改待保存";
  const modeControls = profile && (
    <div className="profile-segments" role="group" aria-label="Profile 方式">
      <Button
        label="追加变更"
        className="profile-control"
        variant="ghost"
        aria-pressed={profile.mode === "append"}
        isDisabled={locked || !!view?.sourceDeleted}
        onClick={() => changeMode("append")}
      />
      <Button
        label="独立 Fork"
        className="profile-control"
        variant="ghost"
        aria-pressed={profile.mode === "fork"}
        isDisabled={locked}
        onClick={() => changeMode("fork")}
      />
    </div>
  );
  return (
    <section
      ref={ref}
      className="profile-page conversation-profile"
      data-narrow={narrow}
      aria-label="Conversation Profile"
    >
      <header className="profile-heading">
        <div className="profile-title">
          <h1>对话配置</h1>
          {conflicts.length > 0 ? (
            <span className="profile-mark" data-tone="warning">
              {conflicts.length} 项待阅
            </span>
          ) : (
            !narrow && <span className="muted">仅影响当前对话</span>
          )}
        </div>
        <Button
          label="返回对话"
          icon={<UiIcon name="chevron" width={14} height={14} />}
          variant="ghost"
          className="profile-control"
          onClick={() => {
            if (ui.resource) void ui.navigate(ui.resource);
          }}
        />
      </header>
      {profile && narrow && (
        <div className="profile-compact-source">
          <span className="profile-mono" title={sourceLabel(profile.source)}>
            <span>{sourceName}</span> v{profile.source.revision}
          </span>
          {modeControls}
        </div>
      )}
      {profile && narrow && (
        <ProfileTabs<(typeof sections)[number]["id"]>
          options={sections.map((section) =>
            section.id === "source" && (conflicts.length || changes.length)
              ? { ...section, label: `${section.label} ${conflicts.length || changes.length}` }
              : section,
          )}
          value={part}
          select={setPart}
        />
      )}
      <div className="profile-scroll">
        {((loading && !mutation.pending) ||
          error ||
          saveError ||
          (!mutation.pending && notice)) && (
          <div className="profile-feedback" role="status">
            {loading && !mutation.pending && "正在读取 Profile…"}
            {error && (
              <>
                <span>
                  {error}
                  {draft ? "，草稿已保留。" : ""}
                </span>
                <Button label="重新连接并读取" variant="ghost" onClick={() => void refresh()} />
              </>
            )}
            {saveError && <span>{saveError}</span>}
            {notice && !error && !saveError && !mutation.pending && <span>{notice}</span>}
          </div>
        )}
        {stale && (
          <div className="profile-banner" role="status" data-tone="warning">
            对话配置已在别处修改，草稿已保留。请核对后重新编辑。{" "}
            <Button
              label="清除草稿并读取"
              variant="ghost"
              onClick={() => {
                store(null);
                void refresh();
              }}
            />
          </div>
        )}
        {profile && (
          <>
            {view?.sourceDeleted && (
              <div className="profile-banner" data-tone="warning">
                来源 Preset 已删除。此对话保留最后保存的配置。
              </div>
            )}
            {conflicts.length > 0 && (
              <div className="profile-banner" data-tone="warning" role="status">
                <span>来源已更新，{conflicts.length} 项保留当前对话值。</span>
                <Button
                  label="审阅重叠项"
                  className="profile-control"
                  variant="ghost"
                  isDisabled={locked}
                  onClick={() => setDialog("review")}
                />
              </div>
            )}
            {saved && checked && (sourcePending || issues.length > 0) && (
              <section
                className="profile-banner profile-check"
                data-tone="warning"
                aria-label="配置可用性检查"
              >
                <div>
                  <strong>{sourcePending ? "来源更新尚未采用" : "当前配置可用性检查"}</strong>
                  <p>
                    当前采用：{sourceLabel(saved.source)} · {modeLabel(saved.mode)}
                  </p>
                  {sourcePending && (
                    <p>
                      本次检查：{sourceLabel(checked.source)} · {modeLabel(checked.mode)}
                    </p>
                  )}
                  {issues.length > 0 && (
                    <ul>
                      {issues.map((issue) => (
                        <li key={issue.code}>
                          {messageForIssue[issue.code]}{" "}
                          <span className="profile-mono">{issue.values.join("、")}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {sourcePending && !dirty && (
                  <Button
                    label="预览来源更新"
                    className="profile-control"
                    variant="ghost"
                    isDisabled={locked}
                    onClick={() => edit(checked)}
                  />
                )}
              </section>
            )}
            <div className="profile-split">
              <aside className="profile-source" hidden={narrow && part !== "source"}>
                <h2>来源 Preset</h2>
                <p>
                  <strong>{sourceName}</strong>{" "}
                  <span className="profile-mono">v{profile.source.revision}</span>
                </p>
                {!narrow && modeControls}
                <p className="muted">
                  {profile.mode === "append"
                    ? "跟随来源更新，单独修改的字段保留本对话值。"
                    : "当前对话保留独立快照，不再跟随来源更新。"}
                </p>
                {alternatePresets.length > 0 && (
                  <Selector
                    label="更换来源 Preset"
                    placeholder="选择其他 Preset"
                    value=""
                    isDisabled={locked}
                    controlClassName="profile-control"
                    presentation="adaptive"
                    options={alternatePresets.map(({ id, name, revision }) => ({
                      value: id,
                      label: `${name} · v${revision}`,
                    }))}
                    onChange={(id) => {
                      const source = alternatePresets.find((row) => row.id === id);
                      if (source)
                        edit({
                          mode: "append",
                          source: sourceFrom(source),
                          desired: source.values,
                          conflicts: [],
                        });
                    }}
                  />
                )}
                {profile.mode === "fork" && (
                  <Button
                    label="保存为全局 Preset"
                    className="profile-control"
                    variant="ghost"
                    isDisabled={
                      !canWrite ||
                      dirty ||
                      connection.person.resources !== "*" ||
                      !!promotion.pending
                    }
                    onClick={() => {
                      setName(`${sourceName ?? "Profile"} Fork`);
                      setDialog("promote");
                    }}
                  />
                )}
                <div className="profile-diff">
                  <div className="profile-section-heading">
                    <h2>相对来源的变更</h2>
                    <span className="profile-mono">{changes.length} 项</span>
                  </div>
                  {changes.length === 0 && <p className="muted">与来源配置一致。</p>}
                  {changes.map((field) => (
                    <div className="profile-diff-row" key={field}>
                      <span>
                        {fieldLabels[field]}{" "}
                        {conflicts.some((row) => row.field === field) && (
                          <span className="profile-mark" data-tone="warning">
                            待阅
                          </span>
                        )}
                      </span>
                      <span
                        className="profile-mono"
                        title={formatProfileValue(profile.desired[field])}
                      >
                        {formatProfileValue(profile.desired[field])}
                      </span>
                      <Button
                        label="恢复来源值"
                        variant="ghost"
                        isDisabled={locked}
                        onClick={() => update(field, profile.source.values[field])}
                      />
                    </div>
                  ))}
                </div>
              </aside>
              <div className="profile-main-editor" hidden={narrow && part === "source"}>
                {view && supportsRetries(connection) && (
                  <div className="actions">
                    <Button label="生成重试" variant="ghost" onClick={() => setRetryOpen(true)} />
                    <RetrySettings
                      ui={ui}
                      connection={connection}
                      target={view.target}
                      open={retryOpen}
                      setOpen={setRetryOpen}
                      disabled={offline}
                    />
                  </div>
                )}
                <ProfileFields
                  ui={ui}
                  connection={connection}
                  target={view?.target}
                  values={profile.desired}
                  locked={locked || !saved}
                  headings={!narrow}
                  hidden={hiddenFields}
                  plugins={view?.plugins}
                  skills={view?.skills}
                  update={update}
                  detail={fieldDetail}
                />
              </div>
            </div>
          </>
        )}
      </div>
      {(dirty || mutation.pending || promotion.pending) && (
        <footer className="profile-dock">
          {mutation.pending ? (
            <>
              <span>
                {mutation.pending === "unreadable"
                  ? "保存记录暂不可读，修改已保留"
                  : mutation.recovery === "checking"
                    ? "正在确认保存结果…"
                    : "暂时无法确认保存结果"}
              </span>
              <Button
                label="检查 Profile 保存结果"
                className="profile-control"
                isDisabled={mutation.busy || mutation.pending === "unreadable"}
                onClick={() => void mutation.run()}
              />
            </>
          ) : promotion.pending ? (
            <>
              <span>
                {promotion.pending === "unreadable"
                  ? "保存记录暂不可读"
                  : promotion.recovery === "checking"
                    ? "正在确认全局 Preset 保存结果…"
                    : "暂时无法确认全局 Preset 保存结果"}
              </span>
              <Button
                label="检查全局 Preset 保存结果"
                className="profile-control"
                isDisabled={promotion.busy || promotion.pending === "unreadable"}
                onClick={() => void promotion.run()}
              />
            </>
          ) : (
            <>
              <span role="status">
                {diff && saved ? (
                  <Button
                    label={changesLabel}
                    endContent={<UiIcon name="chevron" width={14} height={14} />}
                    className="profile-control profile-preview-trigger"
                    variant="ghost"
                    aria-haspopup="dialog"
                    aria-description="本次保存预览"
                    onClick={() => setDialog("preview")}
                  />
                ) : (
                  changesLabel
                )}
              </span>
              <Button
                label="撤销"
                variant="ghost"
                className="profile-control"
                onClick={() => store(null)}
              />
              <Button
                label="保存 Profile"
                className="profile-control"
                isDisabled={!canWrite || saveBlocked}
                onClick={() => void save()}
              />
            </>
          )}
        </footer>
      )}
      <Dialog
        className="gui-modal"
        isOpen={dialog !== null && (!promotion.pending || promotion.busy)}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        width="min(640px, calc(100vw - 24px))"
        aria-label={dialogTitle}
      >
        {dialog && profile && (
          <Layout
            header={
              <LayoutHeader>
                <h2>{dialogTitle}</h2>
              </LayoutHeader>
            }
            content={
              <LayoutContent label="Profile 操作" className="profile-dialog-content">
                {dialog === "preview" ? (
                  diff && saved ? (
                    <dl className="profile-truth">
                      {diff.mode && (
                        <div>
                          <dt>方式</dt>
                          <dd>
                            {modeLabel(saved.mode)} → {modeLabel(profile.mode)}
                          </dd>
                        </div>
                      )}
                      {diff.source && (
                        <div>
                          <dt>来源</dt>
                          <dd>
                            {sourceLabel(saved.source)} → {sourceLabel(profile.source)}
                          </dd>
                        </div>
                      )}
                      {diff.conflicts && (
                        <div>
                          <dt>待审阅项</dt>
                          <dd>
                            {saved.conflicts.map(({ field }) => fieldLabels[field]).join("、") ||
                              "无"}{" "}
                            →{" "}
                            {profile.conflicts.map(({ field }) => fieldLabels[field]).join("、") ||
                              "无"}
                          </dd>
                        </div>
                      )}
                      {diff.fields.map((field) => (
                        <div key={field}>
                          <dt>{fieldLabels[field]}</dt>
                          <dd>
                            <span>已保存：{formatProfileValue(saved.desired[field])}</span>
                            <br />
                            <span>草稿：{formatProfileValue(profile.desired[field])}</span>
                          </dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p>暂时无法取得已保存的配置。</p>
                  )
                ) : dialog === "review" ? (
                  <div className="profile-dialog-flow">
                    {conflicts.length === 0 && <p>重叠项已审阅，保存 Profile 后生效。</p>}
                    {conflicts.map(({ field, fromRevision }) => (
                      <div className="profile-review-row" key={field}>
                        <h3>
                          {fieldLabels[field]}{" "}
                          <span className="profile-mono">
                            v{fromRevision} → v{profile.source.revision}
                          </span>
                        </h3>
                        <dl className="profile-truth">
                          <div>
                            <dt>对话值</dt>
                            <dd>{formatProfileValue(profile.desired[field])}</dd>
                          </div>
                          <div>
                            <dt>来源新值</dt>
                            <dd>{formatProfileValue(profile.source.values[field])}</dd>
                          </div>
                        </dl>
                        <div className="profile-actions">
                          <Button
                            label="保留本地值"
                            variant="ghost"
                            className="profile-control"
                            onClick={() => edit(resolveProfileConflict(profile, field, "local"))}
                          />
                          <Button
                            label="改用来源新值"
                            variant="ghost"
                            className="profile-control"
                            onClick={() => edit(resolveProfileConflict(profile, field, "source"))}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="profile-dialog-flow">
                    <TextInput
                      controlClassName="profile-control"
                      label="Preset 名称"
                      value={name}
                      onChange={setName}
                      isDisabled={promotion.busy || !!promotion.pending}
                    />
                    <dl className="profile-truth">
                      {profileFields.map((field) => (
                        <div key={field}>
                          <dt>{fieldLabels[field]}</dt>
                          <dd>{formatProfileValue(profile.desired[field])}</dd>
                        </div>
                      ))}
                    </dl>
                    {duplicateName && (
                      <p className="error-text" role="alert">
                        此名称已被使用。
                      </p>
                    )}
                    {promotion.error && <p role="alert">{promotion.error}</p>}
                  </div>
                )}
              </LayoutContent>
            }
            footer={
              <LayoutFooter>
                <div className="profile-actions">
                  <Button
                    label={
                      dialog === "preview" ? "返回编辑" : dialog === "review" ? "完成审阅" : "取消"
                    }
                    variant="ghost"
                    className="profile-control"
                    onClick={() => setDialog(null)}
                  />
                  {dialog === "promote" && (
                    <Button
                      label="创建全局 Preset"
                      className="profile-control"
                      isDisabled={
                        !name.trim() ||
                        name.trim().length > 96 ||
                        duplicateName ||
                        promotion.busy ||
                        !!promotion.pending
                      }
                      onClick={() => void promote()}
                    />
                  )}
                </div>
              </LayoutFooter>
            }
          />
        )}
      </Dialog>
    </section>
  );
}
