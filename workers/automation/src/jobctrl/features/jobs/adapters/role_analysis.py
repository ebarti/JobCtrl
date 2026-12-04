"""Source-bound role analysis retains optional multi-model observations."""

from pydantic import ValidationError

from jobctrl.app.errors import AppError
from jobctrl.semantic import DeterminationFailure, Source, validate_citations
from jobctrl.features.jobs.domain.analysis import RoleAnalysis
from jobctrl.features.jobs.domain.postings import digest


INSTRUCTIONS = (
    "Read this exact employer posting to explain the role's mission, ownership and ideal candidate capabilities. "
    "Infer seniority from explicit scope/responsibility, using unknown when insufficient. Every statement and keyword "
    "needs verbatim captured posting citations and explicit uncertainty. Keywords must name actual screening-relevant "
    "skills/tools/qualifications supported by evidence_span; never match by token counts or infer qualifications "
    "from applicant data. requirement_ref must be null unless an exact supplied qualified requirement ID supports it. "
    "Do not create or redefine canonical requirements. Keep model comparison process out of role narrative."
)
PROMPT_VERSION = "role-analysis-v3-offered-sources"
SYNTHESIS_PROMPT_VERSION = "role-analysis-synthesis-v3-offered-sources"
LEGACY_PROMPT_VERSION = "role-analysis-v2-content-bound"
LEGACY_SYNTHESIS_PROMPT_VERSION = "role-analysis-synthesis-v2-content-bound"


class SourceBoundRoleAnalysis:
    def __init__(self, model):
        self.model = model

    @staticmethod
    def _source(posting):
        return Source(source_id="posting-content:v1:" + digest(posting["description"]), text=posting["description"])

    @staticmethod
    def _response_schema(source):
        schema = RoleAnalysis.model_json_schema()
        schema["$defs"]["Citation"]["properties"]["source_id"]["enum"] = [source.source_id]
        return schema

    def _requests(self, posting, models, requirement_context):
        selected = models or [None]
        if (not isinstance(selected, list) or not 1 <= len(selected) <= 3
                or any(model is not None and not isinstance(model, str) for model in selected)):
            raise AppError("invalid_analysis_models", "Choose one to three configured analysis models.")
        source = self._source(posting)
        schema = self._response_schema(source)
        requests = [dict(
            operation="jobs.role_analysis", instructions=INSTRUCTIONS, sources=[source.model_dump()],
            response_schema=schema,
            context={"qualified_requirements": requirement_context or []}, model=model,
            execution=self.model.freeze_execution(model), prompt_version=PROMPT_VERSION, lane="analysis",
        ) for model in selected]
        synthesis = dict(
            operation="jobs.role_analysis_synthesis",
            instructions=INSTRUCTIONS + " Reconcile the supplied model observations against the original posting only. Retain disagreements as uncertainty; model agreement does not establish a fact.",
            sources=[source.model_dump()], response_schema=schema,
            context={"qualified_requirements": requirement_context or []}, execution=self.model.freeze_execution(),
            prompt_version=SYNTHESIS_PROMPT_VERSION, lane="analysis",
        ) if len(selected) > 1 else None
        return selected, source, requests, synthesis

    def request_fingerprint(self, posting, *, models=None, requirement_context=None):
        _, _, requests, synthesis = self._requests(posting, models, requirement_context)
        return self._request_key([self.model.fingerprint(**request) for request in requests], synthesis)

    def _request_key(self, observations, synthesis):
        return digest({"observations": observations,
                       "synthesis": self.model.fingerprint(**synthesis) if synthesis is not None else None})

    @staticmethod
    def _legacy_request(request):
        return {**request, "response_schema": RoleAnalysis.model_json_schema(),
                "prompt_version": LEGACY_PROMPT_VERSION if request["operation"] == "jobs.role_analysis"
                else LEGACY_SYNTHESIS_PROMPT_VERSION}

    def _accepted_observation_current(self, observation, request, source):
        provenance = observation["provenance"]
        receipt = self.model.receipt(provenance["receipt_id"])
        self._check_receipt(receipt, request, provenance["input_fingerprint"])
        return (all(provenance.get(key) == receipt[key] for key in (
                    "receipt_id", "provider", "model", "lane", "prompt_version", "input_fingerprint", "created_at"))
                and self._validate(receipt["value"], source, set()).model_dump() == observation["analysis"])

    def can_reuse(self, posting, accepted, *, models=None):
        """A structural enum upgrade does not revoke valid accepted v2 authority."""
        _, source, requests, synthesis = self._requests(posting, models, None)
        current = self._request_key([self.model.fingerprint(**request) for request in requests], synthesis)
        if accepted.get("request_fingerprint") == current:
            return True
        if accepted.get("prompt_version") != LEGACY_PROMPT_VERSION:
            return False
        legacy = [self._legacy_request(request) for request in requests]
        legacy_synthesis = self._legacy_request(synthesis) if synthesis is not None else None
        expected = self._request_key([self.model.fingerprint(**request) for request in legacy], legacy_synthesis)
        if accepted.get("request_fingerprint") != expected:
            return False
        binding = {"version": 1,
                   "semantic_source": {"source_id": source.source_id, "text_fingerprint": digest(source.text)},
                   "destination_posting": {key: posting[key] for key in ("job_id", "revision", "source_hash")}}
        if accepted.get("source_binding") != binding:
            return False
        try:
            observations = accepted["observations"]
            if not isinstance(observations, list) or len(observations) != len(legacy):
                return False
            if not all(self._accepted_observation_current(observation, request, source)
                       for observation, request in zip(observations, legacy, strict=True)):
                return False
            if legacy_synthesis is not None:
                return self._accepted_observation_current(accepted, legacy_synthesis, source)
            return all(accepted[key] == observations[0][key] for key in ("analysis", "provenance"))
        except (AppError, DeterminationFailure, ValidationError, KeyError, TypeError, ValueError):
            return False

    @staticmethod
    def _validate(value, source, refs):
        result = RoleAnalysis.model_validate(value)
        validate_citations(result, [source])
        if any(keyword.evidence_span not in source.text
               or keyword.requirement_ref is not None and keyword.requirement_ref not in refs
               for keyword in result.keywords):
            raise AppError("analysis_source_binding_invalid", "The role analysis referenced unsupported source evidence.", 409)
        return result

    async def _observation(self, request, source, refs):
        expected = self.model.fingerprint(**request)
        receipt = self.model.find_succeeded(expected)
        if receipt is not None:
            self._check_receipt(receipt, request, expected)
            try:
                result = self._validate(receipt["value"], source, refs)
            except (AppError, DeterminationFailure, ValidationError):
                # A structurally completed call that the owner cannot accept
                # is not reusable authority. This action still gets only its
                # original planned determination, with no repair loop.
                receipt = None
        if receipt is None:
            response = await self.model.determine(**request)
            # Join canonical authority even for a newly returned determination.
            receipt = self.model.receipt(response.provenance["receipt_id"])
            self._check_receipt(receipt, request, expected)
            try:
                result = self._validate(receipt["value"], source, refs)
            except (AppError, DeterminationFailure, ValidationError) as error:
                raise AppError(getattr(error, "code", "analysis_failed"),
                               "The role analysis did not pass validation against the saved posting.",
                               409, {"receiptId": receipt["receipt_id"]}) from None
        provenance = {key: receipt[key] for key in (
            "receipt_id", "provider", "model", "lane", "prompt_version", "input_fingerprint", "created_at",
        )}
        return {"analysis": result.model_dump(), "provenance": provenance}

    @staticmethod
    def _check_receipt(receipt, request, expected):
        if (receipt.get("status") != "succeeded" or receipt.get("input_fingerprint") != expected
                or receipt.get("operation") != request["operation"]
                or receipt.get("prompt_version") != request["prompt_version"]
                or receipt.get("provider") != request["execution"].provider
                or receipt.get("model") != request["execution"].model
                or receipt.get("lane") != request["lane"]):
            raise AppError("analysis_receipt_invalid", "The role analysis receipt does not match its exact input.", 409)

    @staticmethod
    def _failed_request(request, error):
        execution = request["execution"]
        failure = {"provider": execution.provider, "model": execution.model, "code": getattr(error, "code", "analysis_failed")}
        if isinstance(error, AppError) and isinstance(error.details, dict) and isinstance(error.details.get("receiptId"), str):
            failure["receipt_id"] = error.details["receiptId"]
        return failure

    async def analyze(self, posting, *, models=None, requirement_context=None, cancelled=None, refresh_identity=None):
        known = requirement_context or []
        refs = {row.get("requirement_id") or row.get("id") for row in known}
        selected, source, requests, synthesis = self._requests(posting, models, known)
        observations, failures, accepted_requests = [], [], []
        refused_receipts = []
        for model, base_request in zip(selected, requests, strict=True):
            if cancelled and cancelled():
                raise AppError("action_cancelled", "Role analysis was cancelled.", 409)
            request = {**base_request, "context": {**base_request["context"],
                       **({"refresh_identity": refresh_identity} if refresh_identity is not None else {})}}
            try:
                observation = await self._observation(request, source, refs)
                observations.append(observation)
                # Compatibility with ordinary current-input reads is separate
                # from an explicit force action's unique provider receipt.
                accepted_requests.append(self.model.fingerprint(**base_request))
            except Exception as error:
                failure = self._failed_request(request, error)
                if receipt_id := failure.pop("receipt_id", None):
                    refused_receipts.append({"receipt_id": receipt_id, "accepted": False})
                failures.append(failure)
        if not observations:
            if failures and all(failure["code"] == "ai_disabled" for failure in failures):
                raise AppError("ai_disabled", "AI actions are turned off. Enable them in Settings, then retry role analysis.",
                               409, {"failures": failures})
            raise AppError("role_analysis_failed", "No source-bound role analysis completed; the last accepted analysis is retained.",
                           503, {"failures": failures})
        accepted = observations[0]
        if len(observations) > 1:
            if cancelled and cancelled():
                raise AppError("action_cancelled", "Role analysis was cancelled.", 409)
            request = {**synthesis, "context": {**synthesis["context"], "observations": observations,
                       **({"refresh_identity": refresh_identity} if refresh_identity is not None else {})}}
            try:
                accepted = await self._observation(request, source, refs)
            except Exception as error:
                if isinstance(error, AppError) and error.code == "action_cancelled":
                    raise
                failure = self._failed_request(request, error)
                message = "The completed observations could not be combined into an accepted role analysis."
                if failure["code"] == "ai_disabled":
                    message = ("AI actions were turned off before role analysis could combine the completed observations. "
                               "Enable AI actions in Settings, then retry role analysis.")
                raise AppError("role_analysis_failed", message + " Any previous accepted analysis is retained.", 503, {
                    "failures": failures, "synthesis_failure": failure,
                    "observation_receipts": [{"receipt_id": row["provenance"]["receipt_id"], "accepted": True}
                                             for row in observations] + refused_receipts,
                }) from None
        return {
            **accepted, "observations": observations, "failures": failures, "models": selected,
            "prompt_version": PROMPT_VERSION,
            "request_fingerprint": self._request_key(accepted_requests, synthesis if len(observations) > 1 else None),
            "source_binding": {"version": 1,
                "semantic_source": {"source_id": source.source_id, "text_fingerprint": digest(source.text)},
                "destination_posting": {key: posting[key] for key in ("job_id", "revision", "source_hash")}},
        }
