-- Isolated migration rehearsal fixture: preserve a half-Diamond claim-fee carry.
update public.diamond_flip_positions set fee_remainder=5000
where user_id='11111111-1111-4111-8111-111111111111';
