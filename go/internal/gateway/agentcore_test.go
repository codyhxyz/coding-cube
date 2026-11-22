package gateway

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/codyhxyz/coding-cube/go/internal/busy"
)

type fakeAgentCore struct {
	invoked []byte
	fail    error
}

func (f *fakeAgentCore) Ping() busy.Status {
	return busy.Status{Status: "HealthyBusy", TimeOfLastUpdate: 1700000000, Persistence: "session"}
}

func (f *fakeAgentCore) Invoke(body []byte) (any, error) {
	f.invoked = body
	if f.fail != nil {
		return nil, f.fail
	}
	return map[string]any{"op": "state", "state": "ready"}, nil
}

func (f *fakeAgentCore) FaceState(number int) map[string]any {
	return map[string]any{"face": number, "terminalId": "term-x"}
}

func agentCoreServer(t *testing.T) (*fakeAgentCore, *httptest.Server) {
	t.Helper()
	routes := &fakeAgentCore{}
	_, httpServer := newServer(t, func(server *Server) {
		server.AgentCore = routes
		// The container runs gateway-only with no pairing code: AgentCore already
		// authenticated whoever reached this port.
		server.GatewayOnly = true
		server.Token = ""
	})
	return routes, httpServer
}

func TestPingAnswersTheHealthContract(t *testing.T) {
	_, httpServer := agentCoreServer(t)
	response, body := get(t, httpServer.URL, "/ping", nil)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", response.StatusCode)
	}
	var status busy.Status
	if err := json.Unmarshal([]byte(body), &status); err != nil {
		t.Fatal(err)
	}
	if status.Status != "HealthyBusy" || status.TimeOfLastUpdate != 1700000000 {
		t.Fatalf("ping = %+v", status)
	}
}

// The platform is the authenticator and cannot present a pairing code, so the contract
// routes answer before the pairing gate — even from a request that looks remote.
func TestContractRoutesAnswerBeforeThePairingGate(t *testing.T) {
	routes := &fakeAgentCore{}
	_, httpServer := newServer(t, func(server *Server) {
		server.AgentCore = routes
		server.GatewayOnly = true
		// A token IS set here, which would gate /health — the contract routes must not care.
	})

	response, _ := get(t, httpServer.URL, "/ping", map[string]string{"X-Forwarded-For": "10.0.0.1"})
	if response.StatusCode != http.StatusOK {
		t.Fatalf("/ping status = %d, want 200 without a pairing code", response.StatusCode)
	}
	// /health, by contrast, still requires the code once the request looks remote.
	response, _ = get(t, httpServer.URL, "/health", map[string]string{"X-Forwarded-For": "10.0.0.1"})
	if response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("/health status = %d, want 401", response.StatusCode)
	}
}

func TestInvocationsAcceptsPost(t *testing.T) {
	routes, httpServer := agentCoreServer(t)

	response, err := http.Post(httpServer.URL+"/invocations", "application/json",
		strings.NewReader(`{"op":"state","faces":8}`))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(response.Body)

	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.StatusCode, body)
	}
	if !strings.Contains(string(routes.invoked), `"faces":8`) {
		t.Fatalf("the body did not reach Invoke: %s", routes.invoked)
	}
	if !strings.Contains(string(body), `"state":"ready"`) {
		t.Fatalf("body = %s", body)
	}
}

// An empty body is a valid probe: the platform may call this route with a shape of its own.
func TestInvocationsAcceptsAnEmptyBody(t *testing.T) {
	routes, httpServer := agentCoreServer(t)
	response, err := http.Post(httpServer.URL+"/invocations", "application/json", strings.NewReader(""))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", response.StatusCode)
	}
	if string(routes.invoked) != "{}" {
		t.Fatalf("invoked with %q, want {}", routes.invoked)
	}
}

func TestInvocationsRejectsNonJSON(t *testing.T) {
	_, httpServer := agentCoreServer(t)
	response, err := http.Post(httpServer.URL+"/invocations", "application/json", strings.NewReader("not json"))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(response.Body)
	if response.StatusCode != http.StatusBadRequest || !strings.Contains(string(body), "not JSON") {
		t.Fatalf("status = %d body = %s", response.StatusCode, body)
	}
}

func TestInvocationsRejectsAnOversizeBody(t *testing.T) {
	_, httpServer := agentCoreServer(t)
	huge := `{"op":"state","pad":"` + strings.Repeat("x", invocationLimit) + `"}`
	response, err := http.Post(httpServer.URL+"/invocations", "application/json", strings.NewReader(huge))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(response.Body)
	if response.StatusCode != http.StatusBadRequest || !strings.Contains(string(body), "too large") {
		t.Fatalf("status = %d body = %s", response.StatusCode, body)
	}
}

// A 500 keeps the microVM alive to be debugged; an unanswered request looks to AgentCore
// like a container that has stopped responding at all.
func TestAFailedInvocationAnswers500RatherThanHanging(t *testing.T) {
	routes, httpServer := agentCoreServer(t)
	routes.fail = invocationError("herdr is not answering")

	response, err := http.Post(httpServer.URL+"/invocations", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(response.Body)
	if response.StatusCode != http.StatusInternalServerError {
		t.Fatalf("status = %d", response.StatusCode)
	}
	if !strings.Contains(string(body), "herdr is not answering") {
		t.Fatalf("body = %s", body)
	}
}

func TestFaceRouteAnswersLocally(t *testing.T) {
	_, httpServer := agentCoreServer(t)
	response, body := get(t, httpServer.URL, "/internal/face/3", nil)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", response.StatusCode)
	}
	if !strings.Contains(body, `"face":3`) || !strings.Contains(body, "term-x") {
		t.Fatalf("body = %s", body)
	}
}

// cube-wait-face runs inside this microVM. Nothing outside it gets to ask where a face lives.
func TestFaceRouteRefusesARemoteCaller(t *testing.T) {
	_, httpServer := agentCoreServer(t)
	response, body := get(t, httpServer.URL, "/internal/face/3", map[string]string{"X-Forwarded-For": "10.0.0.1"})
	if response.StatusCode != http.StatusForbidden || !strings.Contains(body, "forbidden") {
		t.Fatalf("status = %d body = %s", response.StatusCode, body)
	}
}

// The local gateway must never grow these routes: the local, --expose and Tailscale hosts
// keep exactly the surface they have today.
func TestTheLocalGatewayHasNoContractRoutes(t *testing.T) {
	_, httpServer := newServer(t, nil)
	for _, path := range []string{"/ping", "/internal/face/1"} {
		response, _ := get(t, httpServer.URL, path, nil)
		if response.StatusCode == http.StatusOK {
			t.Fatalf("%s answered on the local gateway", path)
		}
	}
	response, err := http.Post(httpServer.URL+"/invocations", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("/invocations status = %d, want 405 on the local gateway", response.StatusCode)
	}
}
