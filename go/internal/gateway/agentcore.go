package gateway

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"

	"github.com/codyhxyz/coding-cube/go/internal/busy"
	"github.com/codyhxyz/coding-cube/go/internal/originauth"
)

// invocationLimit bounds the /invocations body.
const invocationLimit = 1024 * 1024

var faceRoute = regexp.MustCompile(`^/internal/face/(\d+)$`)

// AgentCoreRoutes is the platform contract. A Server with one installed answers /ping,
// /invocations and /internal/face/N; the local gateway leaves it nil and never grows those
// routes, so the local, --expose and Tailscale hosts keep exactly the surface they have.
type AgentCoreRoutes interface {
	Ping() busy.Status
	Invoke(body []byte) (any, error)
	FaceState(number int) map[string]any
}

// serveAgentCore answers the contract routes and reports whether it handled the request.
//
// These answer before the pairing gate on purpose: the platform is the authenticator, and
// it cannot present a pairing code.
func (server *Server) serveAgentCore(writer http.ResponseWriter, req *http.Request, requestURL *url.URL) bool {
	if server.AgentCore == nil {
		return false
	}
	face := faceRoute.FindStringSubmatch(requestURL.Path)
	if requestURL.Path != "/ping" && requestURL.Path != "/invocations" && face == nil {
		return false
	}

	// A 500 keeps the microVM alive to be debugged; an unanswered request looks to
	// AgentCore like a container that has stopped responding at all.
	switch {
	case requestURL.Path == "/ping":
		sendJSON(writer, http.StatusOK, server.AgentCore.Ping())
	case face != nil:
		// cube-wait-face runs inside this microVM. Nothing outside it gets to ask where a
		// face lives, so this route needs no credential of its own.
		if originauth.RequestIsRemote(req) {
			sendText(writer, http.StatusForbidden, "forbidden")
			return true
		}
		number, err := strconv.Atoi(face[1])
		if err != nil {
			sendJSON(writer, http.StatusBadRequest, map[string]any{"error": "face must be a number"})
			return true
		}
		sendJSON(writer, http.StatusOK, server.AgentCore.FaceState(number))
	default:
		body, err := readInvocationBody(req)
		if err != nil {
			sendJSON(writer, http.StatusBadRequest, map[string]any{"error": err.Error()})
			return true
		}
		reply, err := server.AgentCore.Invoke(body)
		if err != nil {
			sendJSON(writer, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return true
		}
		sendJSON(writer, http.StatusOK, reply)
	}
	return true
}

func readInvocationBody(req *http.Request) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(req.Body, invocationLimit+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > invocationLimit {
		return nil, errInvocationTooLarge
	}
	if len(trimSpace(raw)) == 0 {
		return []byte("{}"), nil
	}
	if !json.Valid(raw) {
		return nil, errInvocationNotJSON
	}
	return raw, nil
}

type invocationError string

func (e invocationError) Error() string { return string(e) }

const (
	errInvocationTooLarge = invocationError("invocation body too large")
	errInvocationNotJSON  = invocationError("invocation body is not JSON")
)

func trimSpace(raw []byte) []byte {
	start, end := 0, len(raw)
	for start < end && isSpace(raw[start]) {
		start++
	}
	for end > start && isSpace(raw[end-1]) {
		end--
	}
	return raw[start:end]
}

func isSpace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\n' || b == '\r'
}
