ALTER TABLE zook_lighttick_outcome_evidence
  ADD COLUMN IF NOT EXISTS structure JSONB;

ALTER TABLE zook_lighttick_outcome_evidence
  ADD CONSTRAINT zook_lighttick_structured_evidence_scope CHECK (
    structure IS NULL OR (
      roadmap_stage_id IS NOT NULL AND source = 'user' AND confirmed
      AND jsonb_typeof(structure) = 'object'
      AND structure ?& ARRAY['role', 'criterionRevision', 'criterionText', 'recordId', 'recordVersion']
      AND structure->>'role' IN ('baseline', 'result')
      AND structure->>'criterionRevision' ~ '^[a-f0-9]{64}$'
      AND jsonb_typeof(structure->'recordVersion') = 'number'
    )
  );
