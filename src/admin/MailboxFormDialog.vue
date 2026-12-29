<script setup lang="ts">
import { RinButton, RinCheckbox, RinColumn, RinDialog, RinInput, RinRow, toast } from "@openrin/ui";
import { Ban } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import {
  MAILBOX_ICON_IDS,
  type MailboxColorId,
  type MailboxIconId,
  type MailboxSummaryDTO,
} from "../server/types.ts";
import { mailboxApi } from "./api.ts";
import { getMailboxInitial, MAILBOX_COLOR_OPTIONS, MAILBOX_LUCIDE_ICONS } from "./mailbox-icons.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const props = defineProps<{
  open: boolean;
  editing: MailboxSummaryDTO | null;
  suggestedDomain: string | null;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  saved: [mailbox: MailboxSummaryDTO];
}>();

const { t } = useMailboxI18n();
const address = ref("");
const label = ref("");
const icon = ref<MailboxIconId>("");
const color = ref<MailboxColorId>("neutral");
const enabled = ref(true);
const saving = ref(false);

const isEdit = computed(() => props.editing !== null);
const dialogTitle = computed(() =>
  isEdit.value ? t("plugin.mailbox.editMailbox") : t("plugin.mailbox.newMailbox"),
);
const addressPlaceholder = computed(() =>
  props.suggestedDomain
    ? `contact@${props.suggestedDomain}`
    : t("plugin.mailbox.addressPlaceholder"),
);
const previewInitial = computed(() =>
  getMailboxInitial(address.value || addressPlaceholder.value, label.value),
);
const lucideIconEntries = Object.entries(MAILBOX_LUCIDE_ICONS) as Array<
  [Exclude<MailboxIconId, "" | "letter">, (typeof MAILBOX_LUCIDE_ICONS)["user"]]
>;

watch(
  () => [props.open, props.editing] as const,
  ([isOpen, editing]) => {
    if (!isOpen) return;
    address.value = editing?.address ?? "";
    label.value = editing?.label ?? "";
    icon.value = editing?.icon ?? "";
    color.value = editing?.color || "neutral";
    enabled.value = editing ? editing.enabled : true;
  },
  { immediate: true },
);

function selectIcon(next: MailboxIconId) {
  icon.value = next;
  if (next && !color.value) {
    color.value = "neutral";
  }
}

function applyDomainSuggestion() {
  if (!props.suggestedDomain || isEdit.value) return;
  const local = address.value.trim().split("@")[0] || "contact";
  address.value = `${local}@${props.suggestedDomain}`;
}

async function submit() {
  if (saving.value || (!isEdit.value && !address.value.trim())) return;
  saving.value = true;
  const effectiveColor: MailboxColorId = icon.value ? color.value || "neutral" : "";
  try {
    const res = isEdit.value
      ? await mailboxApi.updateMailbox(props.editing!.id, {
          label: label.value.trim(),
          icon: icon.value,
          color: effectiveColor,
          enabled: enabled.value,
        })
      : await mailboxApi.createMailbox({
          address: address.value.trim(),
          label: label.value.trim(),
          icon: icon.value,
          color: effectiveColor,
          enabled: enabled.value,
        });
    toast.success(t("plugin.mailbox.saved"));
    emit("saved", res.item);
    emit("update:open", false);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "Failed");
  } finally {
    saving.value = false;
  }
}

void MAILBOX_ICON_IDS;
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="dialogTitle"
    @update:open="emit('update:open', $event)"
  >
    <form @submit.prevent="submit">
      <RinColumn :gap="3">
        <RinColumn :gap="1">
          <RinInput
            v-model="address"
            type="email"
            :label="t('plugin.mailbox.addressLabel')"
            :placeholder="addressPlaceholder"
            :disabled="isEdit"
          />
          <div class="mailbox-domain-hint">
            <span class="rin-text" data-size="xs" data-tone="muted">{{ t("plugin.mailbox.addressHint") }}</span>
            <RinButton
              v-if="!isEdit && props.suggestedDomain && !address.includes('@')"
              type="button"
              size="sm"
              variant="ghost"
              @click="applyDomainSuggestion"
            >
              @{{ props.suggestedDomain }}
            </RinButton>
          </div>
        </RinColumn>

        <RinInput
          v-model="label"
          :label="t('plugin.mailbox.labelField')"
          :placeholder="t('plugin.mailbox.labelPlaceholder')"
        />

        <RinColumn :gap="2">
          <span class="rin-text" data-size="xs" data-weight="medium">{{ t("plugin.mailbox.iconField") }}</span>
          <div class="mailbox-icon-grid">
            <button
              type="button"
              class="mailbox-icon-option mailbox-icon-option-text"
              :data-selected="icon === '' ? 'true' : undefined"
              @click="selectIcon('')"
            >
              <Ban :size="13" />
              <span>{{ t("plugin.mailbox.iconNone") }}</span>
            </button>
            <button
              type="button"
              class="mailbox-icon-option mailbox-icon-option-text"
              :data-selected="icon === 'letter' ? 'true' : undefined"
              @click="selectIcon('letter')"
            >
              <span class="mailbox-account-initial">{{ previewInitial }}</span>
              <span>{{ t("plugin.mailbox.iconLetter") }}</span>
            </button>
            <button
              v-for="[iconId, IconComp] in lucideIconEntries"
              :key="iconId"
              type="button"
              class="mailbox-icon-option"
              :title="iconId"
              :aria-label="iconId"
              :data-selected="icon === iconId ? 'true' : undefined"
              @click="selectIcon(iconId)"
            >
              <component :is="IconComp" :size="15" />
            </button>
          </div>
        </RinColumn>

        <RinColumn v-if="icon !== ''" :gap="2">
          <span class="rin-text" data-size="xs" data-weight="medium">{{ t("plugin.mailbox.colorField") }}</span>
          <div class="mailbox-color-row">
            <button
              v-for="opt in MAILBOX_COLOR_OPTIONS"
              :key="opt.id"
              type="button"
              class="mailbox-color-swatch"
              :aria-label="opt.id"
              :data-selected="color === opt.id ? 'true' : undefined"
              :style="{ '--swatch': opt.swatch }"
              @click="color = opt.id"
            />
          </div>
        </RinColumn>

        <RinCheckbox v-model="enabled" :label="t('plugin.mailbox.enabledField')" />

        <RinRow justify="end" :gap="2">
          <RinButton type="button" variant="secondary" @click="emit('update:open', false)">
            {{ t("plugin.mailbox.cancel") }}
          </RinButton>
          <RinButton
            type="submit"
            variant="primary"
            :loading="saving"
            :disabled="saving || (!isEdit && !address.trim())"
          >
            {{ t("plugin.mailbox.save") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>
