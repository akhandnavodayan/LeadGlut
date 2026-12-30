"use client";

import { useState } from "react";
import { Plus, Sparkles, Trash2, X } from "lucide-react";
import type { OutreachTemplate, OutreachTemplateChannel } from "../../lib/outreach-templates";
import { buildPersonalizedPitch, type PitchTone } from "../../lib/pitch-personalizer";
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
  const [tplTone, setTplTone] = useState<PitchTone>("hinglish");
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
      <div className="settings-card macos-card settings-wide-card">
        <div className="library-header-row">
          <div>
            <span className="panel-kicker">Reusable Category Presets</span>
            <h3>Templates by Industry</h3>
            <p>
              Save custom templates for niches like <code>medical</code>, <code>hospital</code>,{" "}
              or <code>dental</code>. Pick any preset before sending from Saved leads.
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
              {editorOpen ? "Close" : "New Preset"}
            </button>
          )}
        </div>

        {editorOpen && !isTelecaller && (
          <form className="template-editor-box" onSubmit={(e) => void handleTemplateSubmit(e)}>
            <div className="template-editor-grid">
              <label>
                Preset Name
                <input
                  className="macos-input"
                  placeholder="e.g. Medical FSDA Pitch"
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  required
                />
              </label>
              <label>
                Category Keyword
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
            <div className="template-actions-row">
              <label style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <span style={{ fontSize: "0.8rem", opacity: 0.8 }}>AI Tone:</span>
                <select
                  className="macos-input"
                  value={tplTone}
                  onChange={(e) => setTplTone(e.target.value as PitchTone)}
                  aria-label="AI pitch tone"
                >
                  <option value="hinglish">Hinglish</option>
                  <option value="english">English</option>
                  <option value="hindi">Hindi</option>
                </select>
              </label>
              <button
                type="button"
                className="text-button macos-control"
                onClick={() => {
                  const generated = buildPersonalizedPitch({
                    lead: {
                      name: "{{B_Name}}",
                      location: "{{Location}}",
                      category: tplCategory.trim() || "business",
                    },
                    channel: tplChannel,
                    tone: tplTone,
                  });
                  setTplBody(
                    generated.spintaxTemplate
                      .replace(/\{\{B_Name\}\}/g, "<B_Name>")
                      .replace(/\{\{Location\}\}/g, "<Location>"),
                  );
                  if (tplChannel === "email" && generated.subject) {
                    setTplSubject(
                      generated.subject
                        .replace(/\{\{B_Name\}\}/g, "<B_Name>")
                        .replace(/\{\{Location\}\}/g, "<Location>"),
                    );
                  }
                }}
              >
                <Sparkles size={14} /> Generate AI Spintax Pitch
              </button>
            </div>
            <label>
              Message Body (tags: &lt;B_Name&gt;, &lt;Location&gt;, <code>&#123;Hi|Namaste&#125;</code> Spintax, <code>&#123;&#123;name || &quot;Sir/Ma&#39;am&quot;&#125;&#125;</code>)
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
                <strong>Set as channel default</strong>
                <small>Pre-selected automatically in Saved leads batch bar.</small>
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
                {savingTemplate ? "Saving…" : editingId ? "Update Preset" : "Save Preset"}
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
          <p className="history-empty">No presets in this channel yet.</p>
        )}
      </div>
    );
  }

  if (isTelecaller) {
    return (
      <div className="settings-card macos-card">
        <span className="panel-kicker">Automation</span>
        <h3>Managed by Workspace Owner</h3>
        <p>Follow-up sequences and fallback automation settings are controlled by your workspace owner.</p>
      </div>
    );
  }

  return (
    <div className="settings-card macos-card settings-wide-card automation-list-card">
      <div className="library-header-row">
        <div>
          <span className="panel-kicker">Automation Pipeline</span>
          <h3>Follow-Ups, Fallback & Sending Window</h3>
          <p>
            Configure what happens automatically after a message is queued, fails, or goes unanswered.
          </p>
        </div>
        <button
          type="button"
          className="primary-button macos-control"
          disabled={savingAutomation}
          onClick={() => void onSaveAutomation(autoDraft)}
        >
          {savingAutomation ? "Saving…" : "Save Rules"} <span>→</span>
        </button>
      </div>

      <div className="automation-rows-list">
        <div className="automation-setting-block">
          <label className="toggle-row">
            <span>
              <strong>1. Smart Channel Fallback</strong>
              <small>When a WhatsApp number is unreachable or fails, queue a backup message automatically.</small>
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
            <div className="automation-subfields">
              <label>
                Fallback Channel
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
            </div>
          )}
        </div>

        <div className="automation-setting-block">
          <label className="toggle-row">
            <span>
              <strong>2. Business Hours Window (IST)</strong>
              <small>Hold queued WhatsApp & SMS outside your selected IST hours so customers aren&apos;t messaged late at night.</small>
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
            <div className="automation-subfields sequence-two-col">
              <label>
                Start Hour (0–23 IST)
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
                End Hour (1–23 IST)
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
        </div>

        <div className="automation-setting-block">
          <div className="automation-inline-row">
            <div>
              <strong>3. Low Wallet Balance Alert</strong>
              <small>Show an Overview notice when your balance drops to or below this amount (0 = disabled).</small>
            </div>
            <input
              type="number"
              min={0}
              max={5000}
              className="macos-input alert-rupee-input"
              value={autoDraft.lowBalanceAlertRupees}
              onChange={(e) =>
                setAutoDraft((prev) => ({
                  ...prev,
                  lowBalanceAlertRupees: Number(e.target.value) || 0,
                }))
              }
            />
          </div>
        </div>

        <div className="automation-setting-block">
          <label className="toggle-row">
            <span>
              <strong>4. Automated Multi-Day Drip Sequence</strong>
              <small>Send follow-up SMS/Email automatically if a WhatsApp lead hasn&apos;t replied. Stops immediately on reply or Won stage.</small>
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
            <div className="automation-subfields sequence-grid">
              <div className="sequence-two-col">
                <label>
                  Step 2 Delay (Days)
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
                  Step 2 Channel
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
                Step 2 Follow-Up Message
                <textarea
                  className="macos-input"
                  rows={2}
                  value={autoDraft.step2Template}
                  onChange={(e) =>
                    setAutoDraft((prev) => ({ ...prev, step2Template: e.target.value }))
                  }
                />
              </label>
              <div className="sequence-two-col">
                <label>
                  Step 3 Email Delay (Days from start)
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
                  Step 3 Email Subject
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
                Step 3 Email Body
                <textarea
                  className="macos-input"
                  rows={2}
                  value={autoDraft.step3Template}
                  onChange={(e) =>
                    setAutoDraft((prev) => ({ ...prev, step3Template: e.target.value }))
                  }
                />
              </label>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
