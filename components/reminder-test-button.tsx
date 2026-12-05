// "Send a test" in the reminder modal: sends the reminder once now, as
// written (unsaved sections / prompt / message included), to the family
// WhatsApp group, everyone's phones, or one person (send_test_reminder; the
// sweep writes and delivers it in the background, marked as a test).

import React, { useState } from "react";
import { generateClient } from "aws-amplify/data";
import { Button } from "@heroui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@heroui/popover";
import { Select, SelectItem } from "@heroui/select";
import { addToast } from "@heroui/react";
import { FaFlask } from "react-icons/fa";

import { callOp } from "@/lib/ops-client";
import { householdMembers } from "@/lib/household";
import { testAudiences } from "@/lib/reminder-delivery";
import type { ReminderBlock } from "@/lib/reminder-blocks";
import type { Schema } from "@/amplify/data/resource";

const client = generateClient<Schema>({ authMode: "userPool" });
type Person = Schema["homePerson"]["type"];

export function ReminderTestButton({
  reminderId,
  people,
  draft,
}: {
  reminderId: string;
  people: Person[];
  /** The editor's current content, tried instead of what's saved. */
  draft: () => { prompt: string | null; message: string | null; blocks: ReminderBlock[]; link: string | null };
}) {
  const options = testAudiences(householdMembers(people).map((p) => ({ id: p.id, name: p.name, email: p.email })));
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState(options[0]?.key ?? "");
  const [sending, setSending] = useState(false);

  async function send() {
    const a = options.find((o) => o.key === pick);
    if (!a) return;
    setSending(true);
    const res = await callOp(client, "send_test_reminder", { reminderId, to: a.to, channels: a.channels, ...draft() });
    setSending(false);
    if ("error" in res) {
      addToast({ title: "Couldn't send the test", description: res.error, color: "danger" });
      return;
    }
    addToast({ title: `Test on its way: ${a.label}`, description: res.result.note, color: "success" });
    setOpen(false);
  }

  return (
    <Popover isOpen={open} onOpenChange={setOpen} placement="top-start">
      <PopoverTrigger>
        <Button variant="flat" startContent={<FaFlask />}>
          Send a test
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-3 items-stretch gap-3">
        <p className="text-sm">Janet writes it now, as she would when it fires, and sends it once, marked as a test. Unsaved changes are used; nothing is saved.</p>
        <Select size="sm" label="Send to" selectedKeys={pick ? [pick] : []} onChange={(e) => e.target.value && setPick(e.target.value)}>
          {options.map((o) => (
            <SelectItem key={o.key}>{o.label}</SelectItem>
          ))}
        </Select>
        <Button color="primary" size="sm" isLoading={sending} isDisabled={!pick} onPress={send}>
          Send test
        </Button>
      </PopoverContent>
    </Popover>
  );
}
