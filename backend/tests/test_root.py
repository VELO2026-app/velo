# =============================================================================
# Test: Root Endpoint
# =============================================================================
#
# This is the simplest possible test — it verifies that the server starts
# and the root endpoint returns the expected response.
#
# WHY START WITH A TEST?
#   Having at least one test from day one means:
#   1. CI/CD pipeline has something to run (validates the setup works)
#   2. pre-commit hooks can verify pytest is configured correctly
#   3. You establish the habit: every feature starts with a test
# =============================================================================

from httpx import AsyncClient

from tests.brand_free import assert_brand_free


async def test_root_returns_api_info(client: AsyncClient) -> None:
    """Root endpoint returns the API's name, and nothing else.

    The test used to hold `version == "0.1.0"`: GET / then carried a copy
    of the product's version, one of five. BE-239 keeps the version in the
    root package.json alone and names the release of a running app in
    GET /health (PRIMER_RELEASE), so the copy is gone -- and the body is
    held whole, so neither a returned version nor a lost name passes.

    The name was "VELO API" until BE-234: every instance answers here, GooDo
    too, and the owner's ruling 20.12 takes the brand's name out of what
    the backend says -- "API", and no brand form anywhere in the body.
    """
    response = await client.get("/")

    assert response.status_code == 200
    assert response.json() == {"name": "API"}
    assert_brand_free(response.text)
