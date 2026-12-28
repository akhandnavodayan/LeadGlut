"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { OutreachTemplate, OutreachTemplateChannel } from "../../lib/outreach-templates";
import type { OutreachAutomationSettings } from "../../lib/sequence-config";

type Props = {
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
  templates,
  automation,
  savingTemplate,
  savingAutomation,
  isTelecaller,
  onSaveTemplate,
  onDeleteTemplate,
  onSaveAutomation,
}: Props) {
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
  };

  return (
    <div className="settings-extra-stack">
      <div className="settings-card macos-card settings-wide-card">
        <span className="panel-kicker">Template Library</span>
        <h3>Category-wise Outreach Templates</h3>
        <p>
          Alag-alag business category (jaise <code>medical</code>, <code>hospital</code>,{" "}
          <code>dental</code>, <code>school</code>, <code>general</code>) ke liye templates save
          karein aur Saved Leads toolbar se send se pehle pick aur preview karein. Placeholders:{" "}
          <code>&lt;B_Name&gt;</code>, <code>&lt;Location&gt;</code>,{" "}
          <code>&lt;Category&gt;</code>, <code>&lt;Number&gt;</code>.
        </p>

        {!isTelecaller && (
          <form className="template-editor-grid" onSubmit={(e) => void handleTemplateSubmit(e)}>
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
                placeholder="medical / hospital / dental / general"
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
            {tplChannel === "email" && (
              <label className="template-wide-field">
                Email Subject
                <input
                  className="macos-input"
                  value={tplSubject}
                  onChange={(e) => setTplSubject(e.target.value)}
                />
              </label>
            )}
            <label className="template-wide-field">
              Message Body
              <textarea
                className="macos-input"
                rows={4}
                value={tplBody}
                onChange={(e) => setTplBody(e.target.value)}
                required
              />
            </label>
            <label className="toggle-row template-wide-field">
              <span>
                <strong>Set as default for this channel</strong>
                <small>Auto-select when sending bulk outreach.</small>
              </span>
              <input
                type="checkbox"
                checked={tplDefault}
                onChange={(e) => setTplDefault(e.target.checked)}
              />
            </label>
            <div className="template-wide-field template-actions-row">
              <button
                type="submit"
                className="primary-button macos-control"
                disabled={savingTemplate}
              >
                <Plus size={14} /> {savingTemplate ? "Saving…" : editingId ? "Update Template" : "Save Template"}
              </button>
              {editingId && (
                <button
                  type="button"
                  className="text-button macos-control"
                  onClick={() => {
                    setEditingId(null);
                    setTplName("");
                  }}
                >
                  Cancel edit
                </button>
              )}
            </div>
          </form>
        )}

        <div className="template-list-grid">
          {templates.map((tpl) => (
            <div className="template-list-card" key={tpl.id}>
              <div className="template-card-head">
                <div>
                  <strong>{tpl.name}</strong>
                  <div className="template-badges">
                    <span className={`queue-channel-pill ${tpl.channel}`}>{tpl.channel.toUpperCase()}</span>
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
      </div>

      {!isTelecaller && (
        <div className="settings-card macos-card settings-wide-card">
          <span className="panel-kicker">Automation & Sequences</span>
          <h3>Multi-Day Follow-up Sequences & Smart Fallback</h3>
          <p>
            Agar WhatsApp deliver nahi ho (ya lead reply na kare), to automatic fallback aur Day 2 / Day 5 follow-up rules enable karein.
          </p>

          <div className="sequence-grid">
            <label className="toggle-row">
              <span>
                <strong>Smart Channel Fallback</strong>
                <small>Agar WhatsApp send fail ho (not on WhatsApp), to automatic SMS ya Email queue karein.</small>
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
            )}

            <label className="toggle-row">
              <span>
                <strong>Auto Multi-Day Follow-Up Sequence</strong>
                <small>Reply nahi aane par Step 2 (SMS/Email) aur Step 3 (Email) automatically bhejein. Reply aate hi sequence ruk jaata hai.</small>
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
              <>
                <div className="sequence-two-col">
                  <label>
                    Step 2 Delay (Days after WhatsApp)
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
                    rows={3}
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
                  Step 3 Follow-Up Email Body
                  <textarea
                    className="macos-input"
                    rows={3}
                    value={autoDraft.step3Template}
                    onChange={(e) =>
                      setAutoDraft((prev) => ({ ...prev, step3Template: e.target.value }))
                    }
                  />
                </label>
              </>
            )}

            <label className="toggle-row">
              <span>
                <strong>Respect Business Hours (IST Sending Window)</strong>
                <small>Queued WhatsApp & SMS sirf active hours me hi bheje jaayenge.</small>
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

            <label>
              Low Wallet Balance Alert Threshold (₹)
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

            <button
              type="button"
              className="primary-button macos-control"
              disabled={savingAutomation}
              onClick={() => void onSaveAutomation(autoDraft)}
            >
              {savingAutomation ? "Saving…" : "Save Automation & Alert Rules"} <span>→</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
