"use client";

import { useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import type { OutreachTemplate, OutreachTemplateChannel } from "../../lib/outreach-templates";
import type { OutreachAutomationSettings } from "../../lib/sequence-config";

type Props = {
  mode: "library" | "automation";
  templates: OutreachTemplate[];
  automation: OutreachAutomationSettings;
  savingTemplate: boolean;
  savingAutomation: boolean;
  isTelecaller: boolean;
  onSaveTemplate: (payload: {
    id?: string;
    name: string;
    categoryTag: string;
    channel: OutreachTemplateChannel;
    subject?: string;
    body: string;
    isDefault?: boolean;
  }) => Promise<void>;
  onDeleteTemplate: (id: string) => Promise<void>;
  onSaveAutomation: (next: OutreachAutomationSettings) => Promise<void>;
};

export function OutreachTemplatesPanel({
  mode,
  templates,
  automation,
  savingTemplate,
  savingAutomation,
  isTelecaller,
  onSaveTemplate,
  onDeleteTemplate,
  onSaveAutomation,
}: Props) {
  const [channelFilter, setChannelFilter] = useState<"all" | OutreachTemplateChannel>("all");
  const [editorOpen, setEditorOpen] = useState(false);
  const [tplName, setTplName] = useState("");
  const [tplCategory, setTplCategory] = useState("medical");
  const [tplChannel, setTplChannel] = useState<OutreachTemplateChannel>("whatsapp");
  const [tplSubject, setTplSubject] = useState("Quick website proposal for <B_Name>");
  const [tplBody, setTplBody] = useState(
    "Namaste <B_Name> ji,\n\nAapke <Location> business ke liye ek clean mobile website + QR code ready kar sakte hain. Demo dekhne ke liye reply karein.",
  );
  const [tplDefault, setTplDefault] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [autoDraft, setAutoDraft] = useState<OutreachAutomationSettings>(automation);

  const handleTemplateSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!tplName.trim() || !tplBody.trim()) return;
    await onSaveTemplate({
      ...(editingId ? { id: editingId } : {}),
      name: tplName.trim(),
      categoryTag: tplCategory.trim() || "general",
      channel: tplChannel,
      subject: tplChannel === "email" ? tplSubject : "",
      body: tplBody,
      isDefault: tplDefault,
    });
    setEditingId(null);
    setTplName("");
    setTplDefault(false);
    setEditorOpen(false);
  };

  if (mode === "library") {
    const visibleTemplates = channelFilter === "all"
      ? templates
      : templates.filter((item) => item.channel === channelFilter);

    return (
      <div className="outreach-clean-section">
        <div className="settings-card macos-card">
          <div className="library-header-row">
            <div>
              <span className="panel-kicker">Reusable Presets</span>
              <h3>Category-Wise Message Templates</h3>
              <p>
                Har business niche (jaise <strong>medical</strong>, <strong>hospital</strong>,{" "}
                <strong>dental</strong>) ke liye ready-made pitch save karein.
              </p>
            </div>
            {!isTelecaller && (
              <button
                type="button"
                className="primary-button macos-control"
                onClick={() => {
                  setEditingId(null);
                  setTplName("");
                  setEditorOpen((open) => !open);
                }}
              >
                {editorOpen ? <X size={14} /> : <Plus size={14} />}{" "}
                {editorOpen ? "Close Editor" : "Add Template"}
              </button>
            )}
          </div>

          {editorOpen && !isTelecaller && (
            <form className="template-editor-box" onSubmit={(e) => void handleTemplateSubmit(e)}>
              <div className="template-editor-grid">
                <label>
                  Template Name
                  <input
                    className="macos-input"
                    placeholder="e.g. Medical FSDA Pitch"
                    value={tplName}
                    onChange={(e) => setTplName(e.target.value)}
                    required
                  />
                </label>
                <label>
                  Category Tag
                  <input
                    className="macos-input"
                    placeholder="medical / hospital / general"
                    value={tplCategory}
                    onChange={(e) => setTplCategory(e.target.value)}
                  />
                </label>
                <label>
                  Channel
                  <select
                    className="macos-input"
                    value={tplChannel}
                    onChange={(e) => setTplChannel(e.target.value as OutreachTemplateChannel)}
                  >
                    <option value="whatsapp">WhatsApp</option>
                    <option value="sms">SMS</option>
                    <option value="email">Email</option>
                  </select>
                </label>
              </div>
              {tplChannel === "email" && (
                <label>
                  Email Subject
                  <input
                    className="macos-input"
                    value={tplSubject}
                    onChange={(e) => setTplSubject(e.target.value)}
                  />
                </label>
              )}
              <label>
                Message Text (use &lt;B_Name&gt;, &lt;Location&gt;, &lt;Number&gt;)
                <textarea
                  className="macos-input"
                  rows={4}
                  value={tplBody}
                  onChange={(e) => setTplBody(e.target.value)}
                  required
                />
              </label>
              <label className="toggle-row">
                <span>
                  <strong>Default for this channel</strong>
                  <small>Use automatically when clicking Send in Saved leads.</small>
                </span>
                <input
                  type="checkbox"
                  checked={tplDefault}
                  onChange={(e) => setTplDefault(e.target.checked)}
                />
              </label>
              <div className="template-actions-row">
                <button
                  type="submit"
                  className="primary-button macos-control"
                  disabled={savingTemplate}
                >
                  {savingTemplate ? "Saving…" : editingId ? "Update Template" : "Save Template"}
                </button>
                <button
                  type="button"
                  className="text-button macos-control"
                  onClick={() => {
                    setEditorOpen(false);
                    setEditingId(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          <div className="saved-filter-pills library-filter-bar" role="tablist">
            {(
              [
                ["all", `All (${templates.length})`],
                ["whatsapp", "WhatsApp"],
                ["sms", "SMS"],
                ["email", "Email"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={channelFilter === key}
                className={`saved-filter-pill macos-control${channelFilter === key ? " active" : ""}`}
                onClick={() => setChannelFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="template-list-grid">
            {visibleTemplates.map((tpl) => (
              <div className="template-list-card" key={tpl.id}>
                <div className="template-card-head">
                  <div>
                    <strong>{tpl.name}</strong>
                    <div className="template-badges">
                      <span className="queue-channel-pill">{tpl.channel.toUpperCase()}</span>
                      <span className="template-tag-pill">{tpl.categoryTag || "general"}</span>
                      {tpl.isDefault && <span className="template-default-pill">Default</span>}
                    </div>
                  </div>
                  {!isTelecaller && (
                    <div className="template-card-btns">
                      <button
                        type="button"
                        className="text-button macos-control"
                        onClick={() => {
                          setEditingId(tpl.id);
                          setTplName(tpl.name);
                          setTplCategory(tpl.categoryTag || "general");
                          setTplChannel(tpl.channel);
                          setTplSubject(tpl.subject || "");
                          setTplBody(tpl.body);
                          setTplDefault(Boolean(tpl.isDefault));
                          setEditorOpen(true);
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="icon-button macos-control"
                        aria-label={`Delete ${tpl.name}`}
                        onClick={() => void onDeleteTemplate(tpl.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  )}
                </div>
                <p className="template-body-preview">{tpl.body}</p>
              </div>
            ))}
          </div>
          {visibleTemplates.length === 0 && (
            <p className="history-empty">No templates in this channel yet. Click Add Template above.</p>
          )}
        </div>
      </div>
    );
  }

  if (isTelecaller) {
    return (
      <div className="settings-card macos-card">
        <span className="panel-kicker">Automation Rules</span>
        <h3>Managed by Workspace Owner</h3>
        <p>Follow-up sequences and fallback automation settings are controlled by your agency owner.</p>
      </div>
    );
  }

  return (
    <div className="outreach-clean-section">
      <div className="settings-grid">
        <div className="settings-card macos-card">
          <span className="panel-kicker">Step 1 · Backup Delivery</span>
          <h3>Smart Channel Fallback</h3>
          <p>
            Agar kisi customer ka number WhatsApp par nahi milta, to system automatically doosre channel par message bhej dega.
          </p>
          <label className="toggle-row">
            <span>
              <strong>Enable Auto Fallback</strong>
              <small>When WhatsApp fails, trigger backup outreach automatically.</small>
            </span>
            <input
              type="checkbox"
              checked={autoDraft.smartFallbackEnabled}
              onChange={(e) =>
                setAutoDraft((prev) => ({ ...prev, smartFallbackEnabled: e.target.checked }))
              }
            />
          </label>
          {autoDraft.smartFallbackEnabled && (
            <label>
              Backup Channel
              <select
                className="macos-input"
                value={autoDraft.fallbackChannel}
                onChange={(e) =>
                  setAutoDraft((prev) => ({
                    ...prev,
                    fallbackChannel: e.target.value as "sms" | "email" | "both",
                  }))
                }
              >
                <option value="sms">Google Messages SMS</option>
                <option value="email">SMTP Email</option>
                <option value="both">Try SMS first, else Email</option>
              </select>
            </label>
          )}
        </div>

        <div className="settings-card macos-card">
          <span className="panel-kicker">Step 2 · Timing & Alerts</span>
          <h3>Sending Hours & Wallet Alert</h3>
          <p>
            Bhejne ka active samay (IST) aur kam wallet balance par warning limit set karein.
          </p>
          <label className="toggle-row">
            <span>
              <strong>Business Hours Window (IST)</strong>
              <small>Sirf active hours me hi queued WhatsApp/SMS bhejo.</small>
            </span>
            <input
              type="checkbox"
              checked={autoDraft.respectSendWindow}
              onChange={(e) =>
                setAutoDraft((prev) => ({ ...prev, respectSendWindow: e.target.checked }))
              }
            />
          </label>
          {autoDraft.respectSendWindow && (
            <div className="sequence-two-col">
              <label>
                Start Hour (0–23)
                <input
                  type="number"
                  min={0}
                  max={23}
                  className="macos-input"
                  value={autoDraft.sendWindowStartHour}
                  onChange={(e) =>
                    setAutoDraft((prev) => ({
                      ...prev,
                      sendWindowStartHour: Number(e.target.value) || 9,
                    }))
                  }
                />
              </label>
              <label>
                End Hour (1–23)
                <input
                  type="number"
                  min={1}
                  max={23}
                  className="macos-input"
                  value={autoDraft.sendWindowEndHour}
                  onChange={(e) =>
                    setAutoDraft((prev) => ({
                      ...prev,
                      sendWindowEndHour: Number(e.target.value) || 20,
                    }))
                  }
                />
              </label>
            </div>
          )}
          <label>
            Low Wallet Balance Warning (₹)
            <input
              type="number"
              min={0}
              max={5000}
              className="macos-input"
              value={autoDraft.lowBalanceAlertRupees}
              onChange={(e) =>
                setAutoDraft((prev) => ({
                  ...prev,
                  lowBalanceAlertRupees: Number(e.target.value) || 0,
                }))
              }
            />
          </label>
        </div>

        <div className="settings-card macos-card settings-wide-card">
          <span className="panel-kicker">Step 3 · Auto Drip Campaign</span>
          <h3>Multi-Day Follow-Up Sequence</h3>
          <p>
            WhatsApp par reply na aane par 2 din baad automatic SMS/Email aur 5 din baad Email reminder bhejein. Lead ka reply aate hi sequence ruk jaata hai.
          </p>
          <label className="toggle-row">
            <span>
              <strong>Enable Multi-Day Follow-Ups</strong>
              <small>Automatically follow up silently with non-replied WhatsApp leads.</small>
            </span>
            <input
              type="checkbox"
              checked={autoDraft.autoSequenceEnabled}
              onChange={(e) =>
                setAutoDraft((prev) => ({ ...prev, autoSequenceEnabled: e.target.checked }))
              }
            />
          </label>

          {autoDraft.autoSequenceEnabled && (
            <div className="sequence-grid">
              <div className="sequence-two-col">
                <label>
                  Follow-Up #1 Delay (Days)
                  <input
                    type="number"
                    min={1}
                    max={14}
                    className="macos-input"
                    value={autoDraft.step2DelayDays}
                    onChange={(e) =>
                      setAutoDraft((prev) => ({
                        ...prev,
                        step2DelayDays: Number(e.target.value) || 2,
                      }))
                    }
                  />
                </label>
                <label>
                  Follow-Up #1 Channel
                  <select
                    className="macos-input"
                    value={autoDraft.step2Channel}
                    onChange={(e) =>
                      setAutoDraft((prev) => ({
                        ...prev,
                        step2Channel: e.target.value as "sms" | "email",
                      }))
                    }
                  >
                    <option value="sms">SMS</option>
                    <option value="email">Email</option>
                  </select>
                </label>
              </div>
              <label>
                Follow-Up #1 Message
                <textarea
                  className="macos-input"
                  rows={3}
                  value={autoDraft.step2Template}
                  onChange={(e) =>
                    setAutoDraft((prev) => ({ ...prev, step2Template: e.target.value }))
                  }
                />
              </label>
              <div className="sequence-two-col">
                <label>
                  Follow-Up #2 Email Delay (Days from start)
                  <input
                    type="number"
                    min={2}
                    max={30}
                    className="macos-input"
                    value={autoDraft.step3DelayDays}
                    onChange={(e) =>
                      setAutoDraft((prev) => ({
                        ...prev,
                        step3DelayDays: Number(e.target.value) || 5,
                      }))
                    }
                  />
                </label>
                <label>
                  Follow-Up #2 Subject
                  <input
                    className="macos-input"
                    value={autoDraft.step3Subject}
                    onChange={(e) =>
                      setAutoDraft((prev) => ({ ...prev, step3Subject: e.target.value }))
                    }
                  />
                </label>
              </div>
              <label>
                Follow-Up #2 Email Body
                <textarea
                  className="macos-input"
                  rows={3}
                  value={autoDraft.step3Template}
                  onChange={(e) =>
                    setAutoDraft((prev) => ({ ...prev, step3Template: e.target.value }))
                  }
                />
              </label>
            </div>
          )}

          <div style={{ marginTop: "14px" }}>
            <button
              type="button"
              className="primary-button macos-control"
              disabled={savingAutomation}
              onClick={() => void onSaveAutomation(autoDraft)}
            >
              {savingAutomation ? "Saving…" : "Save Automation Rules"} <span>→</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
