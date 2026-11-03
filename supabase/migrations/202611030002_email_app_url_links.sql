-- Make every stored email template link to the canonical app dashboard. The
-- template version trigger records the changed snapshots in email history.
update public.email_templates
set html_body = case
      when position('{{dashboard_url}}' in html_body)>0 then html_body
      else html_body || '<p><a href="{{dashboard_url}}">Open your AI EARN dashboard</a></p>'
    end,
    text_body = case
      when position('{{dashboard_url}}' in text_body)>0 then text_body
      else text_body || E'\nDashboard: {{dashboard_url}}'
    end,
    allowed_variables = case
      when 'dashboard_url'=any(allowed_variables) then allowed_variables
      else array_append(allowed_variables,'dashboard_url')
    end
where category in ('transactional','marketing');
