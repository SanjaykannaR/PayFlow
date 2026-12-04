import os


class DraftingUnavailable(Exception):
    pass


def groq_llm():
    key = os.environ.get("GROQ_API_KEY")
    if not key:
        raise DraftingUnavailable

    # Load CrewAI only when an inference request needs it.
    from crewai import LLM

    model = os.environ.get("GROQ_MODEL", "openai/gpt-oss-20b")
    return LLM(model=f"openai/{model}", custom_openai=True,
               base_url="https://api.groq.com/openai/v1", api_key=key,
               timeout=25, max_retries=0)
