import { useEffect, useRef, useState } from "react";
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
  const [dialog, setDialog] = useState<"review" | "promote" | null>(null);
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
        setError(describeFailure(reason));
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
  const sourceName =
    presets.find(({ id }) => id === profile?.source.id)?.name ?? profile?.source.id;
  const latestSource =
    profile && view?.latestSource?.id === profile.source.id ? view.latestSource : profile?.source;
  const nextSource =
    saved && view?.latestSource ? rebaseConversationProfile(saved, view.latestSource) : saved;
  const issues =
    view?.issues.filter(
      ({ field }) =>
        !dirty ||
        (profile &&
          nextSource &&
          sameProfileValue(profile.desired[field], nextSource.desired[field])),
    ) ?? [];
  const sourceBlocked = !!view?.issues.some(({ blocking }) => blocking) && nextSource !== saved;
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
    if (!profile || !view || !canWrite || issues.some(({ blocking }) => blocking)) return;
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
    const fieldIssues = issues.filter((issue) => issue.field === field);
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
              {issue.blocking ? "不兼容" : "部分生效"}
            </span>
          ))}
        </div>
        {(staged || fieldIssues.length > 0) && saved && (
          <dl className="profile-truth">
            <div>
              <dt>期望</dt>
              <dd>{formatProfileValue(profile.desired[field])}</dd>
            </div>
            <div>
              <dt>已保存</dt>
              <dd>{formatProfileValue(saved.desired[field])}</dd>
            </div>
            {effective !== undefined && (
              <div>
                <dt>实际生效</dt>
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
      className="profile-page"
      data-narrow={narrow}
      aria-label="Conversation Profile"
    >
      <header className="profile-heading">
        <div>
          <p className="profile-eyebrow">Conversation 设置</p>
          <h1>
            Profile{" "}
            {conflicts.length > 0 && (
              <span className="profile-mark" data-tone="warning">
                {conflicts.length} 项待阅
              </span>
            )}
          </h1>
        </div>
        <Button
          label="返回对话"
          variant="ghost"
          className="profile-control"
          onClick={() => {
            if (ui.resource) void ui.navigate(ui.resource);
          }}
        />
      </header>
      {profile && narrow && (
        <div className="profile-compact-source">
          <span className="profile-mono">
            {sourceName} · v{profile.source.revision}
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
        {(loading || error || mutation.error || notice) && (
          <div className="profile-feedback" role="status">
            {loading && "正在读取 Profile…"}
            {error && (
              <>
                <span>
                  {error}
                  {draft ? "，草稿已保留。" : ""}
                </span>
                <Button label="重新连接并读取" variant="ghost" onClick={() => void refresh()} />
              </>
            )}
            {mutation.error && <span>{mutation.error}</span>}
            {notice && !error && !mutation.error && <span>{notice}</span>}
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
                来源 Preset 已删除。此对话保留最后保存的独立配置。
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
            {sourceBlocked && !dirty && nextSource && (
              <div className="profile-banner" data-tone="warning" role="status">
                <span>
                  来源 v{nextSource.source.revision} 需要调整。当前执行继续使用已保存配置。
                </span>
                <Button
                  label="调整来源更新"
                  className="profile-control"
                  variant="ghost"
                  isDisabled={locked}
                  onClick={() => edit(nextSource)}
                />
              </div>
            )}
            {issues.map((issue) => (
              <div key={issue.code} className="profile-banner" data-tone="warning" role="status">
                {messageForIssue[issue.code]}{" "}
                <span className="profile-mono">{issue.values.join("、")}</span>
              </div>
            ))}
            <div className="profile-split">
              <aside className="profile-source" hidden={narrow && part !== "source"}>
                <h2>来源与方式</h2>
                <p>
                  <strong>{sourceName}</strong>{" "}
                  <span className="profile-mono">v{profile.source.revision}</span>
                </p>
                {!narrow && modeControls}
                <p className="muted">
                  {profile.mode === "append"
                    ? "继承来源更新，保留本对话覆盖。"
                    : "当前对话使用独立快照。"}
                </p>
                {presets.length > 0 && (
                  <Selector
                    label="应用来源 Preset"
                    value={
                      presets.some((row) => row.id === profile.source.id) ? profile.source.id : ""
                    }
                    isDisabled={locked}
                    controlClassName="profile-control"
                    presentation="adaptive"
                    options={presets.map(({ id, name, revision }) => ({
                      value: id,
                      label: `${name} · v${revision}`,
                    }))}
                    onChange={(id) => {
                      const source = presets.find((row) => row.id === id);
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
                <ProfileFields
                  ui={ui}
                  connection={connection}
                  target={view?.target}
                  values={profile.desired}
                  locked={locked || !saved}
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
              <span>{mutation.pending === "unreadable" ? "原请求不可读" : "保存结果待核对"}</span>
              <Button
                label="核对原请求"
                className="profile-control"
                isDisabled={mutation.busy || mutation.pending === "unreadable"}
                onClick={() => {
                  void mutation.run().then((ok) => {
                    if (ok) {
                      store(null);
                      void refresh();
                    }
                  });
                }}
              />
            </>
          ) : promotion.pending ? (
            <>
              <span>全局 Preset 保存结果待核对</span>
              <Button
                label="核对原请求"
                className="profile-control"
                isDisabled={promotion.busy || promotion.pending === "unreadable"}
                onClick={() => {
                  void promotion.run().then((ok) => {
                    if (ok) {
                      setDialog(null);
                      void refresh();
                    }
                  });
                }}
              />
            </>
          ) : (
            <>
              <span role="status">
                {offline
                  ? "离线草稿"
                  : `${saved && profile ? profileFields.filter((field) => !sameProfileValue(saved.desired[field], profile.desired[field])).length : ""} 项字段草稿`}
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
                isDisabled={!canWrite || issues.some((issue) => issue.blocking)}
                onClick={() => void save()}
              />
            </>
          )}
        </footer>
      )}
      <Dialog
        isOpen={dialog !== null && (!promotion.pending || promotion.busy)}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        width="min(640px, calc(100vw - 24px))"
        aria-label={dialog === "review" ? "审阅重叠项" : "保存为全局 Preset"}
      >
        {dialog && profile && (
          <Layout
            header={
              <LayoutHeader>
                <h2>{dialog === "review" ? "审阅重叠项" : "保存为全局 Preset"}</h2>
              </LayoutHeader>
            }
            content={
              <LayoutContent label="Profile 操作" className="profile-dialog-content">
                {dialog === "review" ? (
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
                    label={dialog === "review" ? "完成审阅" : "取消"}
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
