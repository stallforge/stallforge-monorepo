-- Narrowing for an assignment: a JSON object of dimension to allowed values, for example {"region":["eu-west"]}.
-- Null means the assignment is not narrowed. The column is additive; an older release ignores it.
ALTER TABLE assignments ADD COLUMN narrowing_json TEXT;
