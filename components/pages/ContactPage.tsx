"use client";

import { FormEvent, useState } from "react";
import { fetchWithTimeout, readApiJson, sanitizeUiError } from "../../lib/safe-fetch";

type ContactFieldErrors = {
  name?: string;
  email?: string;
  subject?: string;
  message?: string;
};

function validateContactForm(form: { name: string; email: string; subject: string; message: string }): ContactFieldErrors {
  const errors: ContactFieldErrors = {};
  if (form.name.trim().length < 2) {
    errors.name = "Enter your full name (at least 2 characters).";
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
    errors.email = "Enter a valid email address such as name@company.com.";
  }
  if (form.subject.trim().length < 3) {
    errors.subject = "Add a short subject describing how we can help.";
  }
  if (form.message.trim().length < 10) {
    errors.message = "Write at least 10 characters so our team understands your request.";
  }
  return errors;
}

export function ContactPage() {
  const [form, setForm] = useState({ name: "", email: "", subject: "", message: "" });
  const [honeypot, setHoneypot] = useState("");
  const [formLoadedAt, setFormLoadedAt] = useState<number>(() => Date.now());
  const [fieldErrors, setFieldErrors] = useState<ContactFieldErrors>({});
  const [status, setStatus] = useState("");
  const [sending, setSending] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validation = validateContactForm(form);
    setFieldErrors(validation);
    if (Object.keys(validation).length > 0) {
      setStatus("");
      return;
    }

    setSending(true);
    setStatus("");
    try {
      const response = await fetchWithTimeout("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          ...(honeypot ? { _hp: honeypot } : {}),
          _formLoadedAt: formLoadedAt,
        }),
      }, 10_000);
      const parsed = await readApiJson(response);
      if (!parsed.ok) throw new Error(parsed.data.error || "Message could not be sent.");
      setForm({ name: "", email: "", subject: "", message: "" });
      setHoneypot("");
      setFormLoadedAt(Date.now());
      setFieldErrors({});
      setStatus("Thanks! Your message has been sent to the LeadGlut team.");
    } catch (error) {
      setStatus(sanitizeUiError(error, "Message could not be sent."));
    } finally {
      setSending(false);
    }
  };

  return (
    <form className="contact-form" noValidate onSubmit={submit}>
      <div className="contact-form-heading">
        <span className="panel-kicker">Send a message</span>
        <h2>Let&apos;s talk.</h2>
        <p>Tell us what you need and our team will get back to you within one business day.</p>
      </div>
      <div style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }} aria-hidden="true">
        <label htmlFor="contact-website">
          Website
          <input
            id="contact-website"
            name="website"
            type="text"
            tabIndex={-1}
            autoComplete="off"
            value={honeypot}
            onChange={(event) => setHoneypot(event.target.value)}
          />
        </label>
      </div>
      <div className="contact-form-grid">
        <label htmlFor="contact-name">
          Name
          <input
            id="contact-name"
            name="name"
            autoComplete="name"
            required
            aria-invalid={Boolean(fieldErrors.name)}
            aria-describedby={fieldErrors.name ? "contact-name-error" : undefined}
            value={form.name}
            onChange={(event) => {
              setForm({ ...form, name: event.target.value });
              if (fieldErrors.name) setFieldErrors((prev) => ({ ...prev, name: undefined }));
            }}
            placeholder="Your name"
          />
          {fieldErrors.name && (
            <span id="contact-name-error" className="field-inline-error" role="alert">
              {fieldErrors.name}
            </span>
          )}
        </label>
        <label htmlFor="contact-email">
          Email
          <input
            id="contact-email"
            name="email"
            autoComplete="email"
            required
            type="email"
            aria-invalid={Boolean(fieldErrors.email)}
            aria-describedby={fieldErrors.email ? "contact-email-error" : undefined}
            value={form.email}
            onChange={(event) => {
              setForm({ ...form, email: event.target.value });
              if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: undefined }));
            }}
            placeholder="you@company.com"
          />
          {fieldErrors.email && (
            <span id="contact-email-error" className="field-inline-error" role="alert">
              {fieldErrors.email}
            </span>
          )}
        </label>
      </div>
      <label htmlFor="contact-subject">
        Subject
        <input
          id="contact-subject"
          name="subject"
          required
          aria-invalid={Boolean(fieldErrors.subject)}
          aria-describedby={fieldErrors.subject ? "contact-subject-error" : undefined}
          value={form.subject}
          onChange={(event) => {
            setForm({ ...form, subject: event.target.value });
            if (fieldErrors.subject) setFieldErrors((prev) => ({ ...prev, subject: undefined }));
          }}
          placeholder="How can we help?"
        />
        {fieldErrors.subject && (
          <span id="contact-subject-error" className="field-inline-error" role="alert">
            {fieldErrors.subject}
          </span>
        )}
      </label>
      <label htmlFor="contact-message">
        Message
        <textarea
          id="contact-message"
          name="message"
          required
          rows={6}
          aria-invalid={Boolean(fieldErrors.message)}
          aria-describedby={fieldErrors.message ? "contact-message-error" : undefined}
          value={form.message}
          onChange={(event) => {
            setForm({ ...form, message: event.target.value });
            if (fieldErrors.message) setFieldErrors((prev) => ({ ...prev, message: undefined }));
          }}
          placeholder="Write your message..."
        />
        {fieldErrors.message && (
          <span id="contact-message-error" className="field-inline-error" role="alert">
            {fieldErrors.message}
          </span>
        )}
      </label>
      <button className="primary-button" disabled={sending}>{sending ? "Sending..." : "Send message"} <span>→</span></button>
      {status && (
        <p
          className={status.startsWith("Thanks") ? "contact-form-success" : "contact-form-error"}
          role={status.startsWith("Thanks") ? "status" : "alert"}
        >
          {status}
        </p>
      )}
    </form>
  );
}
