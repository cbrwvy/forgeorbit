-- Earlier QC discovery labeled a summary as a measurement. Preserve the
-- source and old label in the record. Leave genuine checker data untouched.
UPDATE improvement_observations
SET verified=0,
    evidence_json=json_set(evidence_json,'$.kind','legacy-reviewer-summary','$.previousVerified',json('true'))
WHERE source='qc-review' AND role='developer' AND origin='production' AND verified=1 AND synthetic=0
  AND evidence_json IN (
    json_object('reviewId',source_id,'verdict','CHANGES_REQUESTED'),
    json_object('reviewId',source_id,'verdict','BLOCKED')
  );

-- Correct only unchanged pending drafts written by that importer. Owner
-- edits, already decided candidates and accepted memories remain intact.
UPDATE brain_extraction_candidates AS c
SET title='Reviewer observation',
    content='Reviewer summary: ' || substr(content,length('Measured record: ')+1),
    confidence=0.4,
    quality_json=json_set(quality_json,'$.confidence',0.4),
    provenance_json=json_object(
      'source','self-improvement','verified',json('false'),'establishedFact',json('false'),
      'note','A reviewer summary without independent verification.',
      'previousTitle',title,'previousContent',content,'previousProvenance',json(provenance_json)
    )
WHERE status='candidate' AND source_event_kind='head_decision' AND kind='observation'
  AND extraction_method='self-improvement' AND title='Verified QC failure pattern'
  AND updated_at=created_at AND confidence=0.8 AND json_valid(quality_json)
  AND provenance_json=json_object(
    'source','self-improvement','verified',json('true'),'establishedFact',json('true'),
    'note','Stored metrics from the independent checker. This is not a model self-assessment.'
  )
  AND EXISTS (
    SELECT 1 FROM improvement_observations o
    WHERE o.source='qc-review' AND o.project_path=c.scope_id AND o.verified=0
      AND c.source_event_id='qc-pattern:' || o.source_id
      AND c.content=substr('Measured record: ' || o.summary,1,2000)
      AND CASE WHEN json_valid(o.evidence_json) THEN json_extract(o.evidence_json,'$.kind') END='legacy-reviewer-summary'
  );
