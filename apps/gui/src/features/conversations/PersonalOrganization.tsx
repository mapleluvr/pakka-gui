import { Button } from "@astryxdesign/core/Button";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { Selector } from "@astryxdesign/core/Selector";
import type {
  PocketPersonalNavigation,
  PocketNavigationAction,
} from "@pakka/protocol/pocket";
import { UiIcon } from "../../sdk/icons.js";
import type { Editor } from "./WorkspaceEditor.js";
export function PersonalOrganization({
  navigation,
  blocked,
  personal,
  setEditor,
}: {
  navigation: PocketPersonalNavigation;
  blocked: boolean;
  personal(action: PocketNavigationAction): Promise<void>;
  setEditor(value: Editor): void;
}) {
  return (
    <div className="flow">
      <Selector
        label="个人排序方式"
        value={navigation.mode}
        options={[
          { value: "default", label: "按名称" },
          { value: "session", label: "按 Session 与名称" },
        ]}
        onChange={(mode) => {
          if (mode === "default" || mode === "session")
            void personal({ kind: "mode", mode });
        }}
        isDisabled={blocked}
        presentation="adaptive"
        controlClassName="touch-control"
      />
      <div className="folder-heading">
        <h3>个人文件夹</h3>
        <Button
          label="新建文件夹"
          variant="ghost"
          isDisabled={blocked}
          onClick={() => setEditor({ kind: "folder", name: "" })}
        />
      </div>
      {!navigation.folders.length && (
        <p className="muted">还没有个人文件夹。</p>
      )}
      <ul className="workspace-directory-folders" aria-label="个人文件夹">
        {navigation.folders.map((row) => (
          <li key={row.id}>
            <span>
              <UiIcon name="folder" />
              {row.name}
            </span>
            <MoreMenu
              label={`管理文件夹 ${row.name}`}
              icon={<UiIcon name="more" />}
              className="workspace-directory-icon"
              alignment="end"
              presentation="adaptive"
              isDisabled={blocked}
              items={[
                {
                  label: "重命名",
                  onClick: () =>
                    setEditor({ kind: "folder", id: row.id, name: row.name }),
                },
                {
                  label: "删除",
                  onClick: () =>
                    setEditor({
                      kind: "folder-delete",
                      id: row.id,
                      name: row.name,
                    }),
                },
              ]}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
