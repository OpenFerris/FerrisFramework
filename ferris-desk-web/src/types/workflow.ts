/** Minimal mirror of FerrisCore's `WorkflowSpec` contract. */

export interface WorkflowStateSpec {
  state: string;
  label: string;
  doc_status: string;
  style: string;
  color: string | null;
  allow_edit: string[];
  capabilities: string[];
}

export interface WorkflowTransitionSpec {
  action: string;
  label: string | null;
  from_state: string;
  to_state: string;
  allowed_roles: string[];
  capability: string | null;
  condition: string | null;
  required_fields: string[];
  notify: boolean;
}

export interface WorkflowSpec {
  name: string;
  doctype: string;
  initial_state: string;
  states: WorkflowStateSpec[];
  transitions: WorkflowTransitionSpec[];
}